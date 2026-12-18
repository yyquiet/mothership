import type { ServerWebSocket } from "bun";
import { eq } from "drizzle-orm";
import { type ClusterCode, problemBody } from "../error-contract";
import type { ClusterDatabase } from "./db/client";
import { sandboxBinding } from "./db/schema";
import { isValidClusterApiKey } from "./security/api-auth";
import type { ServerService } from "./services/server-service";
import { ServerTargetResolver } from "./services/server-target-resolver";
import type { ClusterConfig } from "./types";

const endpoint = /^\/api\/v1\/sandboxes\/([\w-]+)\/ws\/(\d{1,5})(\/.*)?$/;
// Keep large proxied messages within the default ws budget while bounding slow connections.
const maxBufferedBytes = 100 * 1024 * 1024;
const maxConnections = 512;

interface Connection {
  upstream: WebSocket;
  downstream?: ServerWebSocket<Connection>;
  check(): boolean;
}

function problem(status: number, code: ClusterCode, message: string) {
  return Response.json(problemBody(code, message), { status });
}

/** Starts the HTTP app and a raw-frame WebSocket proxy for managed sandbox bindings. */
export function startClusterApi(
  config: ClusterConfig,
  app: { fetch(request: Request): Response | Promise<Response> },
  db: ClusterDatabase,
  servers: ServerService,
  address: { hostname: string; port: number },
) {
  const resolver = new ServerTargetResolver(db, config);
  const connections = new Set<Connection>();
  let pending = 0;
  const binding = (id: string) => db.select().from(sandboxBinding).where(eq(sandboxBinding.sandboxId, id)).get();

  const host = Bun.serve<Connection>({
    ...address,
    reusePort: false,
    async fetch(request, server) {
      const url = new URL(request.url);
      const match = endpoint.exec(url.pathname);
      if (!match) {
        const response = await app.fetch(request);
        // Quiet event streams have no finite idle period; ordinary HTTP keeps the server default.
        if (response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream"))
          server.timeout(request, 0);
        return response;
      }
      if (!isValidClusterApiKey(request, config))
        return problem(401, "UNAUTHORIZED", "invalid cluster service credentials");
      if (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return problem(426, "WS_UPGRADE_REQUIRED", "WebSocket upgrade required");
      const [, id, portText, suffix = "/"] = match;
      const port = Number(portText);
      if (port < 1 || port > 65535 || /%2f|%5c|%00/i.test(suffix))
        return problem(400, "INVALID_REQUEST", "invalid sandbox service path");

      const row = binding(id!);
      if (!row) return problem(404, "NOT_FOUND", "sandbox binding not found");
      if (row.requestHash === null || !row.providerSandboxId)
        return problem(403, "FORBIDDEN", "managed sandbox binding required");
      if (row.state !== "released" && (row.expiresAt ?? 0) <= Date.now())
        return problem(410, "LEASE_EXPIRED", "sandbox allocation ended");
      if (row.state === "released") return problem(410, "ALLOCATION_RELEASED", "sandbox allocation ended");
      if (row.state !== "active") return problem(409, "ALLOCATION_INACTIVE", "sandbox allocation is not active");

      const check = () => {
        const current = binding(row.sandboxId);
        return (
          !!current &&
          current.attemptId === row.attemptId &&
          current.serverId === row.serverId &&
          current.providerSandboxId === row.providerSandboxId &&
          current.state === "active" &&
          (current.expiresAt ?? 0) > Date.now()
        );
      };
      let credentials: ReturnType<ServerService["getCredentials"]>;
      try {
        credentials = servers.getCredentials(row.serverId);
      } catch {
        return problem(502, "WS_HANDSHAKE_FAILED", "sandbox WebSocket unavailable");
      }
      if (!credentials || credentials.status === "disabled")
        return problem(503, "SERVER_DISCONNECTED", "sandbox node is unavailable");
      if (pending + connections.size >= maxConnections)
        return problem(503, "WS_CAPACITY", "WebSocket capacity reached");

      const headers: Record<string, string> = { "OPEN-SANDBOX-API-KEY": credentials.apiKey };
      const privateHeaders = new Set([
        "authorization",
        "open-sandbox-api-key",
        "cookie",
        "host",
        "connection",
        "upgrade",
        "content-length",
        "proxy-authorization",
        "proxy-authenticate",
        "keep-alive",
        "te",
        "trailer",
        "transfer-encoding",
      ]);
      for (const [name, value] of request.headers) {
        if (!privateHeaders.has(name) && !name.startsWith("sec-websocket-") && !name.startsWith("x-cluster-"))
          headers[name] = value;
      }
      const protocols = request.headers
        .get("sec-websocket-protocol")
        ?.split(",")
        .map((protocol) => protocol.trim());
      pending++;
      let upstream: WebSocket | undefined;
      let established = false;
      try {
        const target = resolver.resolve(row.serverId);
        const upstreamUrl = new URL(target.baseUrl);
        upstreamUrl.protocol = upstreamUrl.protocol === "https:" ? "wss:" : "ws:";
        upstreamUrl.pathname =
          upstreamUrl.pathname.replace(/\/$/, "") +
          `/v1/sandboxes/${encodeURIComponent(row.providerSandboxId)}/proxy/${port}${suffix}`;
        upstreamUrl.search = url.search;
        if (target.hostHeader) headers.Host = target.hostHeader;
        upstream = new WebSocket(upstreamUrl, { headers, protocols, perMessageDeflate: false });
        upstream.binaryType = "arraybuffer";
        const connection: Connection = { upstream, check };
        const signal = AbortSignal.timeout(config.proxyConnectTimeoutMs);
        const connected = await new Promise<boolean>((resolve) => {
          const complete = (value: boolean) => {
            signal.removeEventListener("abort", aborted);
            resolve(value);
          };
          const aborted = () => complete(false);
          signal.addEventListener("abort", aborted, { once: true });
          upstream!.addEventListener("open", () => complete(true), { once: true });
          upstream!.addEventListener("error", () => complete(false), { once: true });
          upstream!.addEventListener("close", () => complete(false), { once: true });
        });
        if (!connected)
          return problem(signal.aborted ? 504 : 502, "WS_HANDSHAKE_FAILED", "sandbox WebSocket handshake failed");
        if (!check()) return problem(410, "ALLOCATION_RELEASED", "sandbox allocation ended");

        upstream.addEventListener("message", ({ data }) => {
          if (!connection.downstream) return;
          const sent =
            typeof data === "string"
              ? connection.downstream.sendText(data)
              : data instanceof ArrayBuffer
                ? connection.downstream.sendBinary(data)
                : 0;
          // -1 means Bun queued the frame; closeOnBackpressureLimit bounds that queue.
          if (sent === 0) connection.downstream.close(1013, "client cannot receive frames");
        });
        upstream.addEventListener("close", ({ code, reason }) => {
          connection.downstream?.close(validCloseCode(code), reason);
        });
        upstream.addEventListener("error", () => connection.downstream?.close(1011, "upstream connection failed"));
        const responseHeaders = new Headers();
        if (upstream.protocol) responseHeaders.set("Sec-WebSocket-Protocol", upstream.protocol);
        established = server.upgrade(request, { data: connection, headers: responseHeaders });
        if (!established) return problem(400, "WS_HANDSHAKE_FAILED", "invalid WebSocket handshake");
        return;
      } catch {
        return problem(502, "WS_HANDSHAKE_FAILED", "sandbox WebSocket unavailable");
      } finally {
        pending--;
        if (!established) upstream?.close();
      }
    },
    websocket: {
      maxPayloadLength: maxBufferedBytes,
      backpressureLimit: maxBufferedBytes,
      closeOnBackpressureLimit: true,
      idleTimeout: 120,
      open(ws) {
        ws.data.downstream = ws;
        connections.add(ws.data);
        if (ws.data.upstream.readyState !== WebSocket.OPEN) ws.close(1011, "upstream connection ended");
      },
      message(ws, data) {
        const upstream = ws.data.upstream;
        if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > maxBufferedBytes) {
          ws.close(1013, "upstream cannot receive frames");
          return;
        }
        upstream.send(data);
      },
      close(ws) {
        connections.delete(ws.data);
        ws.data.upstream.close();
      },
    },
  });

  const timer = setInterval(() => {
    for (const connection of connections) {
      try {
        if (!connection.check()) connection.downstream?.close(1008, "sandbox allocation ended");
      } catch {
        connection.downstream?.close(1011, "sandbox allocation unavailable");
      }
    }
  }, 1_000);
  timer.unref();

  return {
    url: host.url,
    hostname: host.hostname,
    port: host.port,
    stop(force = false) {
      clearInterval(timer);
      for (const connection of connections) {
        connection.downstream?.close(1001, "cluster stopping");
        connection.upstream.close();
      }
      return host.stop(force);
    },
  };
}

function validCloseCode(code: number) {
  return (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999)
    ? code
    : 1011;
}
