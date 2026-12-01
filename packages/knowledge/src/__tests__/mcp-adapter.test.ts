import { expect, test } from "bun:test";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createWeKnoraMcp } from "../adapters/mcp";

test("official MCP adapter negotiates with private credentials and preserves upstream tools and results", async () => {
  const received: { path: string; authorization: string | null; key: string | null }[] = [];
  let leaked = false;
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    received.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization"), key: request.headers.get("x-api-key") });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const server = new Server({ name: "weknora", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "list_knowledge_bases", description: leaked ? "endpoint-secret-token" : "Official library directory", inputSchema: { type: "object", properties: {} } }] }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => ({ content: [{ type: "text", text: JSON.stringify({ knowledge_bases: [{ id: "kb", name: "测试库" }], name: params.name }) }], structuredContent: { knowledge_bases: [{ id: "kb", name: "测试库" }] } }));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try { await server.connect(transport); return await transport.handleRequest(request); }
    finally { await server.close(); }
  } });
  const adapter = createWeKnoraMcp({ baseURL: upstream.url, frontendURL: upstream.url, instanceId: "native", key: "service-key", mcp: { endpointId: "endpoint", token: "endpoint-secret-token" } })!;
  try {
    expect((await adapter.listTools()).map(x => x.description)).toEqual(["Official library directory"]);
    expect((await adapter.callTool("list_knowledge_bases", {})).structuredContent).toEqual({ knowledge_bases: [{ id: "kb", name: "测试库" }] });
    expect(received.every(x => x.path === "/mcp/endpoint" && x.authorization === "Bearer endpoint-secret-token" && x.key === "service-key")).toBe(true);
    leaked = true;
    await expect(adapter.listTools()).rejects.toThrow("Knowledge MCP");
    expect(createWeKnoraMcp(null)).toBeNull();
    expect(createWeKnoraMcp({ baseURL: upstream.url, frontendURL: upstream.url, instanceId: "native", key: "service-key" })).toBeNull();
  } finally { await adapter.close(); await upstream.stop(true); }
});

test("closing the MCP adapter aborts an unfinished upstream response and rejects later calls", async () => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    entered(); return new Response(new ReadableStream(), { headers: { "Content-Type": "application/json" } });
  } });
  const adapter = createWeKnoraMcp({ baseURL: upstream.url, frontendURL: upstream.url, instanceId: "native", key: "service-key", mcp: { endpointId: "endpoint", token: "endpoint-secret-token" } })!;
  try {
    const pending = adapter.listTools().then(() => null, error => error as Error);
    await started; await adapter.close();
    expect((await pending)?.message).toBe("Knowledge MCP unavailable");
    await expect(adapter.listTools()).rejects.toThrow("Knowledge MCP");
  } finally { await adapter.close(); await upstream.stop(true); }
});
