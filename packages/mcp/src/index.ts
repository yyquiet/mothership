import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { IdentityError } from "@mothership/identity";
import { Elysia, t, type Static } from "elysia";
import { guardedUpstream, PublicationError, publicationRoutes, uuid, type PublicationDependencies, type ResourceAccess, type ResourceScope } from "@mothership/publications";

export type McpEndpoint = { url: URL; bearer?: string; organizations: ReadonlySet<string> };
const endpoint = t.String({ pattern: "^[a-z][a-z0-9_-]{0,49}$" });
const schema = t.Object({
  endpoint, url: t.Optional(t.String({ maxLength: 2000 })), tools: t.Optional(t.Array(t.String({ maxLength: 160 }), { maxItems: 200 })),
});
export type McpDefinition = Static<typeof schema>;
const adminPath = "/api/organizations/:organizationId/mcp";
const sessionHeader = "mcp-session-id";
const passHeaders = ["accept", "content-type", "mcp-protocol-version", "last-event-id"];
const sessionLimit = 4096;
const idlePeriod = 2 * 60 * 60 * 1000;

type Session = { upstream: string; workspace: string; versionId: string; idleUntil: number };

function credentials(entry: McpEndpoint) {
  return entry.bearer ? { Authorization: `Bearer ${entry.bearer}` } : undefined;
}

async function probe(entry: McpEndpoint) {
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

/** Publishes approved remote MCP connections and isolates their upstream sessions per workspace. */
export function createMcpModule(deps: PublicationDependencies & {
  access: ResourceAccess; endpoints: ReadonlyMap<string, McpEndpoint>;
}) {
  const { identity, access, endpoints } = deps;
  const sessions = new Map<string, Session>();
  const approved = (organizationId: string, key: string) => {
    const entry = endpoints.get(key);
    return entry && (entry.organizations.has("*") || entry.organizations.has(organizationId)) ? entry : null;
  };
  const resolve = (organizationId: string, definition: McpDefinition) => {
    const entry = approved(organizationId, definition.endpoint);
    return entry && entry.url.href === definition.url ? entry : null;
  };
  const { plugin, store } = publicationRoutes({
    ...deps, kind: "mcp", path: adminPath, schema,
    async prepare(input, { organizationId }) {
      const entry = approved(organizationId, input.endpoint);
      if (!entry) throw new PublicationError(422, "MCP endpoint is not approved for this organization");
      return { endpoint: input.endpoint, url: entry.url.href, tools: await probe(entry) };
    },
  });
  const visible = async (scope: ResourceScope, id: string) => {
    const item = await store.visible(scope, id);
    return item && resolve(scope.organizationId, item.version.definition) ? item : null;
  };
  const configPlugin = new Elysia({ name: "mothership.mcp.config" })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message });
    });
  const requireAdmin = async (request: Request, organizationId: string) => {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new PublicationError(401, "Sign in required");
    if (!(await identity.requireOrg(actor, organizationId, true)).active) throw new PublicationError(409, "Organization is suspended");
  };
  return {
    plugin: plugin.use(configPlugin
      .get(adminPath + "/endpoints", async ({ request, params: { organizationId } }) => {
        await requireAdmin(request, organizationId);
        return [...endpoints].flatMap(([id, entry]) => approved(organizationId, id) ? [{
          id, host: entry.url.host, auth: entry.bearer ? "bearer" : "none",
        }] : []);
      }, { params: t.Object({ organizationId: uuid }) })
      .post(adminPath + "/probe", async ({ request, params: { organizationId }, body }) => {
        await requireAdmin(request, organizationId);
        const entry = approved(organizationId, body.endpoint);
        if (!entry) throw new PublicationError(404, "MCP endpoint not found");
        return { tools: await probe(entry) };
      }, { params: t.Object({ organizationId: uuid }), body: t.Object({ endpoint }) })
      .all("/api/runtime/mcp/:id", async ({ request, params: { id } }) => {
        if (!["GET", "POST", "DELETE"].includes(request.method)) return new Response(null, { status: 405 });

        const scope = await access(request);
        const item = scope && await visible(scope, id);
        const entry = item && scope && resolve(scope.organizationId, item.version.definition);
        if (!entry) return Response.json({ error: "MCP resource not available" }, { status: 403 });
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
        return guardedUpstream(request, async () => {
          const currentScope = await access(request);
          return !!currentScope && !!(await visible(currentScope, id));
        }, async (signal) => {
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
      }, { params: t.Object({ id: uuid }), parse: "none" })),
    async current(scope: ResourceScope) {
      return (await store.current(scope)).filter(({ version }) => !!resolve(scope.organizationId, version.definition));
    },
    visible,
    async published(organizationId: string, id: string) {
      const item = await store.published(organizationId, id);
      return item && resolve(organizationId, item.version.definition) ? item : null;
    },
  };
}
