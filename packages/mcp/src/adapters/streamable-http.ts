import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { guardedUpstream, PublicationError } from "@mothership/publications";
import type { McpEndpoint } from "../definition";

const sessionHeader = "mcp-session-id";
const passHeaders = ["accept", "content-type", "mcp-protocol-version", "last-event-id"];
const sessionLimit = 4096;
const idlePeriod = 2 * 60 * 60 * 1000;

type Session = { upstream: string; workspace: string; versionId: string; idleUntil: number };

function credentials(entry: McpEndpoint) {
  return entry.bearer ? { Authorization: `Bearer ${entry.bearer}` } : undefined;
}

/** Discovers tools exposed by a platform-configured endpoint. */
export async function probe(entry: McpEndpoint) {
  const signal = AbortSignal.timeout(8000);
  const client = new Client({ name: "mothership-admin-probe", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(entry.url, {
    requestInit: { headers: credentials(entry) },
    fetch: (url, init) => fetch(url, { ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal }),
  });
  try {
    await client.connect(transport, { signal });
    const list = await client.listTools({}, { signal });
    return list.tools.slice(0, 200).map(({ name }) => name.slice(0, 160));
  } catch {
    throw new PublicationError(502, "MCP tool discovery failed; verify the endpoint and service credential");
  } finally {
    if (transport.sessionId) await transport.terminateSession().catch(() => undefined);
    await client.close().catch(() => undefined);
  }
}


/** Proxies Streamable HTTP and keeps upstream session IDs private and workspace-specific. */
export function createMcpTransport() {
  const sessions = new Map<string, Session>();
  return async (request: Request, id: string, entry: McpEndpoint, authorized: () => Promise<boolean>) => {
    const workspace = createHash("sha256").update(request.headers.get("Authorization") ?? "").digest("hex");
    const key = request.headers.get(sessionHeader);
    const session = key ? sessions.get(key) : undefined;
    if (key && (!session || session.idleUntil < Date.now() || session.workspace !== workspace || session.versionId !== id))
      return Response.json({ error: "MCP session not found" }, { status: 404 });
    const headers = new Headers(credentials(entry));
    for (const name of passHeaders) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (session) {
      headers.set(sessionHeader, session.upstream);
      session.idleUntil = Date.now() + idlePeriod;
    }
    // No query parameters or caller headers can redirect the request or replace the service identity.
    return guardedUpstream(request, authorized, async (signal) => {
      const response = await fetch(entry.url, {
        method: request.method, signal, headers, redirect: "error",
        body: request.method === "POST" ? request.body : undefined,
      });
      if (key && (request.method === "DELETE" || response.status === 404)) sessions.delete(key);
      if (response.status >= 400) {
        await response.body?.cancel();
        return Response.json({ error: "MCP upstream rejected request" }, { status: response.status });
      }
      const outgoing = new Headers(response.headers);
      outgoing.delete(sessionHeader);
      const issued = response.headers.get(sessionHeader);
      if (request.method === "POST" && !key && issued) {
        if (sessions.size >= sessionLimit) for (const [id, value] of sessions) if (value.idleUntil < Date.now()) sessions.delete(id);
        if (sessions.size >= sessionLimit) {
          await response.body?.cancel();
          return Response.json({ error: "MCP session capacity reached" }, { status: 503 });
        }
        const local = crypto.randomUUID();
        sessions.set(local, { upstream: issued, workspace, versionId: id, idleUntil: Date.now() + idlePeriod });
        outgoing.set(sessionHeader, local);
      }
      return new Response(response.body, { status: response.status, headers: outgoing });
    }, ["content-type", sessionHeader, "mcp-protocol-version"]);

  };
}
