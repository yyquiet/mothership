import { readMcpJson } from "../adapters/json";
import { createHash } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, CallToolResultSchema, ErrorCode, InitializeRequestSchema, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { ResourceAccess, ResourceScope } from "@mothership/publications";
import { connectMcp, containsSecrets, toolValidator } from "../adapters/streamable-http";
import type { createMcpSandboxLeases } from "../adapters/tool-sandbox";
import type { createMcpService } from "./mcp";

const sessionHeader = "mcp-session-id";
const agentHeader = "x-mothership-agent-version";
const versionIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const idlePeriod = 5 * 60_000;
const sessionLimit = 512;
type Dependencies = {
  access: ResourceAccess;
  authorizeAgent?: (scope: ResourceScope, agentVersionId: string, mcpVersionId: string) => Promise<boolean>;
};
type Session = {
  id: string;
  binding: string;
  credential: string;
  agent: string | null;
  versionId: string;
  idleUntil: number;
  expiry: number;
  lastCheck: () => Promise<boolean>;
  upstream: Awaited<ReturnType<typeof connectMcp>>;
  transport: WebStandardStreamableHTTPServerTransport;
  stop: AbortController;
};

const forbidden = () => Response.json({ error: "MCP resource not available" }, { status: 403 });
const missing = () => Response.json({ error: "MCP session not found" }, { status: 404 });
const unavailable = () => Response.json({ error: "MCP service unavailable" }, { status: 502 });
const digest = (input: string) => createHash("sha256").update(input).digest("hex");

/** Mediates private upstream MCP sessions and continuously applies current workspace and Agent permissions. */
export function createMcpRuntime({ access, authorizeAgent }: Dependencies, service: ReturnType<typeof createMcpService>,
  leases: ReturnType<typeof createMcpSandboxLeases>) {
  const sessions = new Map<string, Session>();
  const initializing = new Map<AbortController, { versionId: string; promise: Promise<Response> }>();
  let stopped = false;
  let sweep: Promise<void> | undefined;
  const authorized = async (request: Request, versionId: string, agent: string | null) => {
    const scope = await access(request);
    if (!scope || (agent !== null && (!versionIdPattern.test(agent) || !await authorizeAgent?.(scope, agent, versionId)))) return null;
    const item = await service.visible(scope, versionId);
    return item ? { scope, item } : null;
  };

  async function end(session: Session) {
    if (!sessions.delete(session.id)) return;
    session.stop.abort();
    await Promise.allSettled([session.transport.close(), session.upstream.close()]);
  }

  /** Cancels both initialized and opening sessions for the committed version identities. */
  async function stopVersions(versionIds: readonly string[]) {
    const ids = new Set(versionIds);
    const pending = [...initializing].filter(([, opening]) => ids.has(opening.versionId));
    for (const [controller] of pending) controller.abort();
    const selected = [...sessions.values()].filter(session => ids.has(session.versionId));
    await Promise.all([...pending.map(([, opening]) => opening.promise), ...selected.map(end)]);
    return { ended: selected.length };
  }

  const expired = (session: Session) => session.idleUntil <= Date.now() || session.expiry <= Date.now() || session.upstream.disconnected;
  const bindingFor = (scope: ResourceScope, credential: string, agent: string | null, id: string) =>
    JSON.stringify([scope.organizationId, scope.memberId, credential, agent, id]);

  async function reconcile() {
    if (sweep) return sweep;
    sweep = Promise.allSettled([leases.reconcile(), (async () => {
      const snapshot = [...sessions.values()];
      for (let index = 0; index < snapshot.length; index += 16) {
        await Promise.allSettled(snapshot.slice(index, index + 16).map(async session => {
          if (expired(session) || await session.lastCheck().then(allowed => !allowed, () => false)) await end(session);
        }));
      }
    })()]).then(results => {
      const failed = results.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
    }).finally(() => { sweep = undefined; });
    return sweep;
  }

  async function handle(session: Session, request: Request, parsedBody?: unknown) {
    if (session.stop.signal.aborted) return missing();
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        session.transport.handleRequest(request, parsedBody === undefined ? undefined : { parsedBody }),
        new Promise<Response>(resolve => {
          abort = () => resolve(missing());
          session.stop.signal.addEventListener("abort", abort, { once: true });
          if (session.stop.signal.aborted) abort();
        }),
      ]);
    } finally { if (abort) session.stop.signal.removeEventListener("abort", abort); }
  }

  return {
    reconcile,
    stopVersions,
    sessionCount: (versionId: string) => [...sessions.values()].filter(session => session.versionId === versionId).length,
    async stopSessions(versionId: string) {
      return stopVersions([versionId]);
    },
    async close() {
      stopped = true;
      for (const pending of initializing.keys()) pending.abort();
      await Promise.allSettled([...[...initializing.values()].map(opening => opening.promise), ...[...sessions.values()].map(end)]);
      await sweep?.catch(() => undefined);
      await leases.close();
    },
    async request(request: Request, versionId: string) {
      if (!["GET", "POST", "DELETE"].includes(request.method)) return new Response(null, { status: 405 });
      if (stopped) return unavailable();
      const bearer = request.headers.get("Authorization");
      if (!bearer) return forbidden();
      const credential = digest(bearer), agent = request.headers.get(agentHeader);
      const key = request.headers.get(sessionHeader), session = key === null ? undefined : sessions.get(key);
      const auth = await authorized(request, versionId, agent);
      if (!auth) {
        if (session && session.credential === credential && session.agent === agent && session.versionId === versionId) await end(session);
        return forbidden();
      }
      const binding = bindingFor(auth.scope, credential, agent, versionId);
      if (key !== null) {
        if (!session || session.binding !== binding) return missing();
        if (expired(session)) { await end(session); return missing(); }
        session.idleUntil = Date.now() + idlePeriod;
        // The SDK validates session and protocol headers before closing transport on DELETE.
        const response = await handle(session, request);
        if (request.method === "DELETE" && response.ok) await end(session);
        return response;
      }
      if (request.method !== "POST") return missing();
      const message = await readMcpJson(request, 64 * 1024).catch(() => null);
      if (!InitializeRequestSchema.safeParse(message).success)
        return Response.json({ error: "MCP initialize required" }, { status: 400 });
      if (sessions.size + initializing.size >= sessionLimit)
        return Response.json({ error: "MCP session capacity reached" }, { status: 503 });
      const stop = new AbortController();
      const authRequest = new Request(request.url, { headers: { Authorization: bearer } });
      const lastCheck = async () => {
        const current = await authorized(authRequest, versionId, agent);
        return !!current && bindingFor(current.scope, credential, agent, versionId) === binding;
      };
      const open = (async () => {
        let opening: Session["upstream"] | undefined, created: Session | undefined;
        try {
          const { definition } = auth.item.version;
          const config = await service.connection(definition, auth.item.resource.id);
          const validators = new Map(definition.tools.map(tool => [tool.name, toolValidator(tool)]));
          opening = await connectMcp(config, leases, AbortSignal.any([stop.signal, request.signal, AbortSignal.timeout(65_000)]));
          if (stop.signal.aborted || !await lastCheck()) { await opening.close(); return forbidden(); }
          const upstream = opening, local = crypto.randomUUID();
          const server = new Server({ name: "mothership-mcp", version: "1.0.0" }, { capabilities: { tools: {} } });
          const transport = new WebStandardStreamableHTTPServerTransport({
            sessionIdGenerator: () => local, enableJsonResponse: true, maxRequestBodySize: 1024 * 1024,
          });
          const established: Session = { id: local, binding, credential, agent, versionId, lastCheck, stop, upstream, transport,
            idleUntil: Date.now() + idlePeriod, expiry: upstream.expiresAt?.getTime() ?? Infinity };
          server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: definition.tools }));
          server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
            if (!await lastCheck()) {
              setTimeout(() => { void end(established); }, 0);
              throw new McpError(ErrorCode.InvalidRequest, "MCP resource not available");
            }
            const validate = validators.get(params.name);
            if (!validate) throw new McpError(ErrorCode.InvalidParams, "Tool is not in this MCP version");
            if (!validate(params.arguments ?? {})) throw new McpError(ErrorCode.InvalidParams, "Tool arguments do not match the published input schema");
            let result;
            try {
              result = await upstream.client.callTool({ name: params.name, arguments: params.arguments ?? {} }, CallToolResultSchema, {
                signal: AbortSignal.any([stop.signal, extra.signal]), timeout: 60_000,
              });
            } catch {
              setTimeout(() => { void end(established); }, 0);
              throw new McpError(ErrorCode.InternalError, "MCP tool execution failed");
            }
            if (result.isError || containsSecrets(config, result)) throw new McpError(ErrorCode.InternalError, "MCP tool execution failed");
            return result;
          });
          await server.connect(transport);
          if (stop.signal.aborted) { await Promise.allSettled([opening.close(), transport.close()]); return forbidden(); }
          sessions.set(local, established);
          created = established;
          const response = await handle(established, request, message);
          if (!response.ok) await end(established);
          return response;
        } catch {
          if (created) await end(created);
          else await opening?.close().catch(() => undefined);
          return unavailable();
        }
      })();
      initializing.set(stop, { versionId, promise: open });
      try { return await open; }
      finally { initializing.delete(stop); }
    },
  };
}
