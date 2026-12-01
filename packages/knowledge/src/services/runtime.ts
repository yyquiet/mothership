import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { KnowledgeDependencies, KnowledgeEngine } from "../types";
import type { KnowledgeMcp } from "../adapters/mcp";
import type { createKnowledgeService } from "./knowledge";
import { createKnowledgeMcpScope, knowledgeMcpTools, type KnowledgeMcpTool } from "./mcp-scope";

/** Relays the official read-only MCP catalog and calls, checking current platform authorization at delivery. */
export function createKnowledgeRuntime(deps: Pick<KnowledgeDependencies, "access" | "authorizeAgent">, service: ReturnType<typeof createKnowledgeService>,
  engine: KnowledgeEngine | null, upstream: KnowledgeMcp | null) {
  let closed = false;
  return {
    close: async () => { closed = true; await upstream?.close(); },
    async request(request: Request, versionId: string): Promise<Response> {
      if (closed || !upstream || !engine) return Response.json({ error: "Official knowledge MCP unavailable" }, { status: 503 });
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const agent = request.headers.get("x-mothership-agent-version");
      const authorized = async (policyOnly = true) => {
        const scope = await deps.access(request);
        if (!scope || !request.headers.has("Authorization") || (agent !== null && (!z.uuid().safeParse(agent).success || !await deps.authorizeAgent?.(scope, agent, versionId)))) throw new McpError(ErrorCode.InvalidRequest, "Knowledge resource not available");
        const item = await (policyOnly ? service.policyVisible(scope, versionId) : service.visible(scope, versionId));
        if (!item) throw new McpError(ErrorCode.InvalidRequest, "Knowledge resource not available"); return item;
      };
      let initial;
      try { initial = await authorized(false); } catch { return Response.json({ error: "Knowledge resource not available" }, { status: 403 }); }
      const libraryId = initial.version.definition.knowledgeBaseId;
      const check = async () => { const current = await authorized(); if (current.version.definition.knowledgeBaseId !== libraryId) throw new McpError(ErrorCode.InvalidRequest, "Knowledge resource not available"); };
      const server = new Server({ name: "mothership-knowledge", version: "2.0.0" }, { capabilities: { tools: {} }, instructions: "Use list_knowledge_bases to identify this authorized library by name before retrieving documents." });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 64 * 1024 });
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        await check();
        const tools = (await upstream.listTools(request.signal)).filter(tool => knowledgeMcpTools.includes(tool.name as KnowledgeMcpTool));
        if (new Set(tools.map(tool => tool.name)).size !== knowledgeMcpTools.length) throw new McpError(ErrorCode.InternalError, "Official knowledge tools unavailable");
        const catalog = knowledgeMcpTools.map(name => {
          const tool = tools.find(tool => tool.name === name)!;
          return { ...tool, description: `Knowledge base ${JSON.stringify(initial.resource.name)}. ${tool.description ?? ""}`,
            ...(name === "search_knowledge" ? { inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, mode: { type: "string", enum: ["semantic"], default: "semantic" } } } } : {}) };
        });
        await check(); return { tools: catalog };
      });
      server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        await check();
        const name = params.name as KnowledgeMcpTool;
        if (!knowledgeMcpTools.includes(name)) throw new McpError(ErrorCode.InvalidParams, "Unknown knowledge tool");
        try {
          const bound = createKnowledgeMcpScope(engine, libraryId, initial.resource.name);
          const args = await bound.arguments(name, params.arguments ?? {});
          await check();
          const result = await bound.result(name, await upstream.callTool(name, args, request.signal));
          await check(); return result;
        } catch { throw new McpError(ErrorCode.InternalError, "Knowledge source is unavailable or changed; refresh the source"); }
      });
      try { await server.connect(transport); return await transport.handleRequest(request); }
      catch { return Response.json({ error: "Knowledge runtime unavailable" }, { status: 503 }); }
      finally { await server.close().catch(() => undefined); }
    },
  };
}
