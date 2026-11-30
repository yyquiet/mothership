import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { KnowledgeDependencies } from "../types";
import type { createKnowledgeService } from "./knowledge";

const nativeId = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/);
const argumentsByName = {
  search_knowledge: z.strictObject({ query: z.string().trim().min(1).max(2000) }),
  list_documents: z.strictObject({ page: z.number().int().min(1).max(20_000).optional(), pageSize: z.number().int().min(1).max(50).optional(), query: z.string().max(200).optional() }),
  read_document: z.strictObject({ documentId: nativeId, cursor: z.string().max(4096).optional(), referenceId: z.string().max(4096).optional() }),
};
const toolDescriptions = { search_knowledge: "Search this one authorized knowledge base using semantic retrieval. Returns verified current citations without generating an answer.", list_documents: "List documents from this one authorized knowledge base with their current processing states.", read_document: "Read the current parsed document. Pass an earlier search hit id as referenceId to verify an unchanged citation; changed references are rejected." };

/** Stateless read-only MCP checks current membership, policy and Agent selection on every request and delivery. */
export function createKnowledgeRuntime(deps: Pick<KnowledgeDependencies, "access" | "authorizeAgent">, service: ReturnType<typeof createKnowledgeService>) {
  let closed = false;
  return {
    close: async () => { closed = true; },
    async request(request: Request, versionId: string): Promise<Response> {
      if (closed) return Response.json({ error: "Knowledge runtime unavailable" }, { status: 503 });
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const agent = request.headers.get("x-mothership-agent-version");
      const authorized = async (policyOnly = true) => {
        const scope = await deps.access(request);
        if (!scope || !request.headers.has("Authorization") || (agent !== null && (!z.uuid().safeParse(agent).success || !await deps.authorizeAgent?.(scope, agent, versionId)))) throw new McpError(ErrorCode.InvalidRequest, "Knowledge resource not available");
        const item = await (policyOnly ? service.policyVisible(scope, versionId) : service.visible(scope, versionId));
        if (!item || !service.reader) throw new McpError(ErrorCode.InvalidRequest, "Knowledge resource not available"); return item;
      };
      let initial;
      try { initial = await authorized(false); } catch { return Response.json({ error: "Knowledge resource not available" }, { status: 403 }); }
      const libraryId = initial.version.definition.knowledgeBaseId;
      const check = async () => { const current = await authorized(); if (current.version.definition.knowledgeBaseId !== libraryId) throw new McpError(ErrorCode.InvalidRequest, "Knowledge resource not available"); };
      const server = new Server({ name: "mothership-knowledge", version: "1.0.0" }, { capabilities: { tools: {} } });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 64 * 1024 });
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        await check(); return { tools: Object.entries(argumentsByName).map(([name, schema]) => ({ name, description: toolDescriptions[name as keyof typeof toolDescriptions], inputSchema: z.toJSONSchema(schema) as { type: "object" } })) };
      });
      server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        await check();
        const name = params.name as keyof typeof argumentsByName, schema = argumentsByName[name];
        if (!schema) throw new McpError(ErrorCode.InvalidParams, "Unknown knowledge tool");
        const parsed = schema.safeParse(params.arguments ?? {});
        if (!parsed.success) throw new McpError(ErrorCode.InvalidParams, "Invalid knowledge tool arguments");
        try {
          let result: unknown;
          if (name === "search_knowledge") { const input = argumentsByName.search_knowledge.parse(parsed.data); result = { results: await service.reader!.search(libraryId, input.query, check) }; }
          else if (name === "list_documents") { const input = argumentsByName.list_documents.parse(parsed.data); result = await service.reader!.list(libraryId, input, check); }
          else { const input = argumentsByName.read_document.parse(parsed.data); result = await service.reader!.read(libraryId, input.documentId, input.cursor, check, input.referenceId); }
          await check(); return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch { throw new McpError(ErrorCode.InternalError, "Knowledge source is unavailable or changed; refresh the source"); }
      });
      try { await server.connect(transport); return await transport.handleRequest(request); }
      catch { return Response.json({ error: "Knowledge runtime unavailable" }, { status: 503 }); }
      finally { await server.close().catch(() => undefined); }
    },
  };
}
