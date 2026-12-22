import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { requestIdFor } from "@mothership/api/server";
import type { ResourceAccess, ResourceScope } from "@mothership/publications";
import { z } from "zod";
import type { createResourceService } from "./resources";

/** Stateless MCP transport. Every request is independently bound to the exact workspace scope and Agent pin. */
export function createResourceRuntime(access: ResourceAccess, resources: ReturnType<typeof createResourceService>) {
  return async (request: Request, versionId: string) => {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const agent = request.headers.get("x-mothership-agent-version");
    let initial: ResourceScope | undefined;
    async function check() {
      const scope = await access(request);
      if (!scope || !request.headers.has("Authorization") || agent !== null && !z.uuid().safeParse(agent).success ||
        initial && (initial.memberId !== scope.memberId || initial.organizationId !== scope.organizationId))
        throw new McpError(ErrorCode.InvalidRequest, "Resource unavailable");
      initial ??= scope;
      return resources.authorize(scope, versionId, agent);
    }
    // 保留失联时原有的 403。由 MCP 解析请求，只有 tools/call 记录拒绝，工具发现不记为调用。
    const requestId = requestIdFor(request);
    const forbidden = () => Response.json({ error: "Resource unavailable" }, { status: 403, headers: { "X-Request-Id": requestId } });
    const first = await check().catch(() => null);
    if (!first) return forbidden();

    // MCP 透传原生 JSON-RPC，不经过普通 JSON 包装；请求头与宿主审计共用服务端编号。
    const server = new Server({ name: "mothership-extension-resources", version: "1.0.0" }, { capabilities: { tools: {} } });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 128 * 1024 });
    const unavailable = () => new McpError(ErrorCode.InternalError, "Resource unavailable or input invalid");
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      if (first.type.recordUnavailable) throw unavailable();
      const { row, type } = await check().catch(() => { throw unavailable(); });
      if (type.recordUnavailable) throw unavailable();
      const { inputs, tool, description } = row.version.definition;
      const properties = Object.fromEntries(Object.entries(inputs).map(([key, title]) =>
        [key, { type: "string", description: title, minLength: 1, maxLength: 2048 }]));
      return { tools: [{ name: tool, description: row.version.name + " · " + description, annotations: { readOnlyHint: true },
        inputSchema: { type: "object", properties, required: Object.keys(inputs), additionalProperties: false } }] };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      try {
        if (first.type.recordUnavailable) {
          await first.type.recordUnavailable(first.actorId, requestId);
          throw unavailable();
        }
        const { text } = await resources.execute(check, params.arguments ?? {}, request.signal, requestId, params.name);
        return { content: [{ type: "text", text }] };
      } catch { throw unavailable(); }
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      if (first.type.recordUnavailable) return forbidden();
      response.headers.set("X-Request-Id", requestId);
      return response;
    } catch { return Response.json({ error: "Resource runtime unavailable" }, { status: 503, headers: { "X-Request-Id": requestId } }); }
    finally { await server.close().catch(() => undefined); }
  };
}
