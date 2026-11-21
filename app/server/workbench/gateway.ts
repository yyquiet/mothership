import type { ServerWebSocket } from "bun";
import { Elysia, t } from "elysia";
import { IdentityError, type createIdentityModule } from "@mothership/identity";
import { relayKey, WorkspaceError, type createSandboxesModule } from "@mothership/sandboxes";
import { createWorkbenchSessions } from "./sessions";

type Identity = Pick<ReturnType<typeof createIdentityModule>, "actor">;
type Workspaces = Pick<ReturnType<typeof createSandboxesModule>["service"], "ownedTarget" | "adminTarget">;
type Target = NonNullable<Awaited<ReturnType<Workspaces["ownedTarget"]>>>;
type Socket = { upstream: WebSocket; verify(): Promise<boolean>; socket?: ServerWebSocket<Socket>; busy?: boolean };
const limit = 4 * 1024 * 1024;
const sessionCookie = "mothership-workbench";
const id = t.String({ format: "uuid" });

/** Creates the authenticated browser handoff and a separately hosted DSH gateway. */
export function createWorkbench(options: {
  identity: Identity; workspaces: Workspaces; cluster: { url: URL; key: string };
  domain: string; port: number; secure: boolean; relaySecret: string;
}) {
  const { identity, workspaces, cluster, domain, port, secure } = options;
  const sessions = createWorkbenchSessions();
  const opened = new Set<Socket>();
  const dshCookies = new Map<string, { instance: string; cookie: string; expires: number }>();
  const external = (workspaceId: string) => new URL(`${secure ? "https" : "http"}://${workspaceId}.${domain}${port ? ":" + port : ""}`);
  const workspacePath = "/api/organizations/:organizationId/sandboxes/:id";
  const params = t.Object({ organizationId: id, id });
  const requireActor = async (request: Request) => {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new WorkspaceError(401, "Sign in required");
    return actor;
  };
  const sendRelay = (target: Target, path: string, method: string, timeout: number) => fetch(upstreamUrl(target, path), {
    headers: clusterHeaders(target), method, redirect: "error", signal: AbortSignal.timeout(timeout),
  });
  const plugin = new Elysia({ name: "mothership.workbench" })
    .onError(({ error, status }) => {
      if (error instanceof WorkspaceError || error instanceof IdentityError) return status(error.status, { error: error.message });
    })
    .get(workspacePath + "/diagnostic", async ({ request, params }) => {
      const { workspace, target } = await workspaces.adminTarget(await requireActor(request), params.organizationId, params.id);
      if (!target) return { workspace, dsh: "unavailable", sync: "unknown" };
      try {
        const response = await sendRelay(target, "/__mothership/diagnostic", "GET", 12_000);
        if (response.ok) {
          const result: unknown = await response.json();
          if (result && typeof result === "object" && "dsh" in result && "sync" in result &&
            ["ready", "failed", "starting"].some((state) => state === result.dsh) &&
            ["current", "disabled", "pending", "unknown"].some((state) => state === result.sync)) {
            return { workspace, dsh: result.dsh, sync: result.sync };
          }
        }
      } catch { /* The separate Cluster state remains available when the relay is unreachable. */ }
      return { workspace, dsh: "unavailable", sync: "unknown" };
    }, { params })
    .post(workspacePath + "/restart", async ({ request, params, status }) => {
      const { target } = await workspaces.adminTarget(await requireActor(request), params.organizationId, params.id);
      if (!target) return status(409, { error: "Workspace is not running" });
      try {
        const response = await sendRelay(target, "/__mothership/restart", "POST", 20_000);
        if (response.status === 409) return status(409, { error: "DSH restart already in progress" });
        if (!response.ok) return status(502, { error: "DSH restart request failed" });
        for (const [key, item] of dshCookies) if (item.instance === target.instanceId) dshCookies.delete(key);
        return status(202, { state: "starting" });
      } catch { return status(502, { error: "DSH restart outcome is uncertain; check diagnostics" }); }
    }, { params })
    .post(workspacePath + "/connect",
    async ({ request, params, status }) => {
      const actor = await identity.actor(request.headers);
      const cookie = request.headers.get("cookie");
      if (!actor || !cookie) return status(401, { error: "Sign in required" });
      const target = await workspaces.ownedTarget(actor, params.organizationId, params.id).catch(() => null);
      if (!target) return status(404, { error: "Workspace is not available" });
      try {
        if (!(await sendRelay(target, "/__mothership/ready", "GET", 4000)).ok)
          return status(425, { error: "DSH is starting" });
      } catch { return status(425, { error: "DSH is not ready" }); }
      const handoff = sessions.issue({ workspaceId: params.id, organizationId: params.organizationId, identityCookie: cookie });
      if (!handoff) return status(503, { error: "Too many pending connections" });
      const url = external(params.id);
      url.pathname = "/_handoff";
      url.hash = handoff;
      return { url: url.href };
    }, { params },
  );

  const clusterHeaders = (target: Target) => new Headers({ Authorization: `Bearer ${cluster.key}`,
    "X-Mothership-Relay-Key": relayKey(options.relaySecret, target.instanceId),
  });
  const upstreamUrl = (target: Target, path: string) => new URL(
    `/api/v1/sandboxes/${target.instanceId}/proxy/v1/sandboxes/${encodeURIComponent(target.providerId)}/proxy/3080${path}`, cluster.url,
  );
  const dshCookie = async (ticket: string, target: Target) => {
    const cached = dshCookies.get(ticket);
    if (cached?.instance === target.instanceId && cached.expires > Date.now()) return cached.cookie;
    const response = await fetch(upstreamUrl(target, "/__mothership/session"), {
      headers: clusterHeaders(target), method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("cookie" in result) || typeof result.cookie !== "string" ||
      !/^dsh-auth-[\w-]+=[\w.\-=]+$/.test(result.cookie)) return null;
    for (const [key, value] of dshCookies) if (value.expires <= Date.now()) dshCookies.delete(key);
    dshCookies.set(ticket, { instance: target.instanceId, cookie: result.cookie, expires: target.expiresAt.getTime() });
    return result.cookie;
  };

  function start(address: { hostname: string; port: number }) {
    const host = Bun.serve<Socket>({
      ...address, reusePort: false,
      async fetch(request, server) {
        const authority = request.headers.get("host") ?? "";
        const workspaceId = authority.split(".")[0] ?? "";
        if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(workspaceId) || authority !== external(workspaceId).host)
          return new Response("Unknown workspace host", { status: 404 });
        const url = new URL(request.url);
        const origin = request.headers.get("origin");
        if ((origin && origin !== external(workspaceId).origin) || request.headers.get("sec-fetch-site") === "cross-site" && url.pathname !== "/_handoff")
          return new Response("Invalid origin", { status: 403 });
        if (url.pathname === "/_handoff") {
          if (request.method === "GET") return handoffPage();
          if (request.method !== "POST" || origin !== external(workspaceId).origin)
            return new Response("Invalid request", { status: 403 });
          const contentLength = Number(request.headers.get("content-length"));
          if (contentLength !== 32) return new Response("Invalid ticket", { status: 400 });
          const session = sessions.redeem(await request.text(), workspaceId);
          if (!session) return new Response("Handoff expired", { status: 401 });
          return new Response(null, { status: 204, headers: {
            "Set-Cookie": `${sessionCookie}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? "; Secure" : ""}`,
            "Cache-Control": "no-store",
          } });
        }
        if (url.pathname.startsWith("/__mothership/") || url.searchParams.has("token"))
          return new Response("Not found", { status: 404 });
        const key = request.headers.get("cookie")?.match(/(?:^|;\s*)mothership-workbench=([\w-]+)/)?.[1];
        const lookup = async () => {
          const session = key ? sessions.read(key, workspaceId) : null;
          if (!session) return null;
          const actor = await identity.actor(new Headers({ cookie: session.identityCookie }));
          if (!actor) return null;
          return workspaces.ownedTarget(actor, session.organizationId, workspaceId).catch(() => null);
        };
        try {
          const target = await lookup();
          if (!key || !target) return new Response("Return to Mothership to open your workspace", { status: 401 });
          let cookie = await dshCookie(key, target);
          if (!cookie) return new Response("DSH is starting. Return to Mothership and retry shortly.", { status: 503 });
          const headers = clusterHeaders(target);
          headers.set("X-Mothership-DSH-Cookie", cookie);
          if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
            if (url.pathname !== "/api/remote.mux" || origin !== external(workspaceId).origin || opened.size >= 512)
              return new Response("WebSocket unavailable", { status: 403 });
            const wsUrl = new URL(`/api/v1/sandboxes/${target.instanceId}/ws/3080${url.pathname}${url.search}`, cluster.url);
            wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
            const protocols = request.headers.get("sec-websocket-protocol")?.split(",").map((value) => value.trim());
            const Client = WebSocket as typeof WebSocket & (new (url: URL, options: { headers: Record<string, string>; protocols?: string[] }) => WebSocket);
            const upstream = new Client(wsUrl, { headers: Object.fromEntries(headers), protocols });
            upstream.binaryType = "arraybuffer";
            const state: Socket = { upstream, verify: async () => (await lookup())?.instanceId === target.instanceId };
            upstream.addEventListener("message", ({ data }) => {
              const socket = state.socket;
              if (!socket) return;
              const sent = typeof data === "string" ? socket.sendText(data) :
                data instanceof ArrayBuffer ? socket.sendBinary(data) : 0;
              if (sent <= 0) socket.close(1013);
            });
            upstream.addEventListener("close", () => state.socket?.close(1001));
            const success = await waitForOpen(upstream);
            if (!success || !await state.verify()) {
              upstream.close();
              return new Response("Upstream connection unavailable", { status: 502 });
            }
            const responseHeaders = new Headers();
            if (upstream.protocol) responseHeaders.set("Sec-WebSocket-Protocol", upstream.protocol);
            if (server.upgrade(request, { data: state, headers: responseHeaders })) return;
            upstream.close();
            return new Response("Invalid WebSocket upgrade", { status: 400 });
          }
          for (const name of ["accept", "content-type", "range", "if-none-match", "if-modified-since"]) {
            const value = request.headers.get(name);
            if (value) headers.set(name, value);
          }
          const init = { method: request.method, headers,
            body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
            duplex: "half" as const, redirect: "manual" as const, signal: request.signal };
          const upstream = upstreamUrl(target, url.pathname + url.search);
          let response = await fetch(upstream, init);
          if (request.method === "GET" && response.status === 401) {
            dshCookies.delete(key);
            cookie = await dshCookie(key, target);
            if (cookie) {
              await response.body?.cancel();
              headers.set("X-Mothership-DSH-Cookie", cookie);
              response = await fetch(upstream, init);
            }
          }
          const outgoing = new Headers(response.headers);
          for (const name of ["set-cookie", "server", "content-encoding", "content-length", "connection", "transfer-encoding"]) outgoing.delete(name);
          outgoing.set("Cache-Control", "no-store");
          outgoing.set("Referrer-Policy", "no-referrer");
          return new Response(response.body, { status: response.status, headers: outgoing });
        } catch {
          return new Response("Workspace connection unavailable", { status: 502 });
        }
      },
      websocket: {
        maxPayloadLength: limit, backpressureLimit: limit, closeOnBackpressureLimit: true, idleTimeout: 120,
        open(socket) {
          socket.data.socket = socket;
          opened.add(socket.data);
          if (socket.data.upstream.readyState !== WebSocket.OPEN) socket.close(1011);
        },
        message(socket, value) {
          const upstream = socket.data.upstream;
          if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > limit) { socket.close(1013); return; }
          upstream.send(value);
        },
        close(socket) { opened.delete(socket.data); socket.data.upstream.close(); },
      },
    });
    const timer = setInterval(() => {
      for (const item of opened) {
        if (item.busy) continue;
        item.busy = true;
        void item.verify().then((valid) => { if (!valid) item.socket?.close(1008); },
          () => item.socket?.close(1011)).finally(() => { item.busy = false; });
      }
    }, 2000);
    timer.unref();
    return { port: host.port, async stop() { clearInterval(timer); await host.stop(true); } };
  }
  return { plugin, start };
}

function waitForOpen(socket: WebSocket) {
  return new Promise<boolean>((resolve) => {
    const finish = (value: boolean) => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => finish(false), 5000);
    socket.addEventListener("open", () => finish(true), { once: true });
    socket.addEventListener("error", () => finish(false), { once: true });
    socket.addEventListener("close", () => finish(false), { once: true });
  });
}

function handoffPage() {
  return new Response(`<!doctype html><meta charset="utf-8"><title>进入工作台</title><p id="state">正在连接工作台…</p>
<script>const ticket=location.hash.slice(1); history.replaceState(null,"",location.pathname);
(async()=>{const response=await fetch("/_handoff",{method:"POST",body:ticket});
if(response.ok) location.replace("/"); else state.textContent="登录链接已过期，请返回 Mothership 重试。"})()
.catch(()=>{state.textContent="无法连接工作台，请返回 Mothership 重试。"});</script>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" },
  });
}
