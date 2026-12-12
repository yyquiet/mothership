import { expect, test } from "bun:test";
import { createKnowledgeRuntime } from "../services/runtime";
import type { createKnowledgeService } from "../services/knowledge";
import type { KnowledgeEngine } from "../types";
import type { KnowledgeMcp } from "../adapters/mcp";

const versionId = crypto.randomUUID(), agentId = crypto.randomUUID(), scope = { organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() };
function fixture() {
  let visible = true, selected = true, stamp = "original", foreign = false;
  let inFlight: () => void = () => undefined;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const item = () => visible ? { resource: { id: "platform-library", name: "我的测试2" }, version: { definition: { instanceId: "native", knowledgeBaseId: "kb-a" } } } : null;
  const service = { visible: async () => item(), policyVisible: async () => item() } as unknown as ReturnType<typeof createKnowledgeService>;
  const engine = {
    document: async (id: string) => ({ libraryId: ["doc-a", "doc-same-library"].includes(id) ? "kb-a" : "kb-b", readable: true, stamp, view: { id, title: "Document", status: "ready" } }),
    chunk: async (id: string) => ({ id, documentId: id === "chunk-a" ? "doc-a" : "doc-b", libraryId: id === "chunk-a" ? "kb-a" : "kb-b", readable: true, stamp, content: "Current evidence https://native.example/r/private-download" }),
  } as unknown as KnowledgeEngine;
  const upstream: KnowledgeMcp = {
    listTools: async () => ["list_knowledge_bases", "search_knowledge", "list_documents", "read_document", "delete_document"].map(name => ({ name, description: "Official " + name,
      inputSchema: { type: "object" as const, properties: { query: { type: "string" }, mode: { type: "string", enum: ["hybrid", "semantic", "keyword"] } }, "x-official-schema": true } })),
    callTool: async (name, args) => {
      calls.push({ name, args }); inFlight();
      const result = name === "list_knowledge_bases" ? { knowledge_bases: [{ id: "kb-a", name: "我的测试2" }, { id: "kb-b", name: "另一组织私有库" }], total: 2 }
        : name === "search_knowledge" ? { mode: "semantic", knowledge_base_ids: [foreign ? "kb-b" : "kb-a"], results: [{ chunk_id: "chunk-a", knowledge_id: "doc-a", knowledge_base_id: "kb-a", content: "Current evidence https://native.example/r/private-download" }], count: 1 }
        : name === "list_documents" ? { knowledge_base_id: "kb-a", documents: [{ id: foreign ? "doc-b" : "doc-a", title: "Document" }], total: 1 }
        : { knowledge_base_id: "kb-a", knowledge_id: "doc-a", chunks: [{ chunk_id: "chunk-a", knowledge_id: "doc-a", content: "Current evidence https://native.example/r/private-download" }], next_offset: 1 };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    }, close: async () => undefined,
  };
  const runtime = createKnowledgeRuntime({ access: async request => request.headers.get("Authorization") === "Bearer member" ? scope : null, authorizeAgent: async () => selected }, service, engine, upstream);
  const call = (method: string, params: unknown = {}, token = "member", agent?: string) => runtime.request(new Request("https://platform.example/api/v1/runtime/knowledge/" + versionId, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(agent ? { "x-mothership-agent-version": agent } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), versionId);
  return { call, calls, runtime, service, engine, upstream, deny: () => { visible = false; }, unselect: () => { selected = false; }, changeDocument: () => { stamp = "changed"; }, foreign: () => { foreign = true; }, duringCall: (fn: () => void) => { inFlight = fn; } };
}
const invoke = async (f: ReturnType<typeof fixture>, name: string, args: Record<string, unknown> = {}, token = "member", agent?: string) =>
  await (await f.call("tools/call", { name, arguments: args }, token, agent)).json() as any;

test("proxy preserves official schemas, exposes four read-only tools and identifies the bound library", async () => {
  const f = fixture(), listed = await (await f.call("tools/list")).json() as any;
  expect(listed.result.tools.map((row: any) => row.name)).toEqual(["list_knowledge_bases", "search_knowledge", "list_documents", "read_document"]);
  for (const row of listed.result.tools) { expect(row.description).toContain("我的测试2"); expect(row.inputSchema["x-official-schema"]).toBe(true); }
  expect(listed.result.tools.find((x: any) => x.name === "search_knowledge").inputSchema.properties.mode.enum).toEqual(["semantic"]);
  const directory = await invoke(f, "list_knowledge_bases");
  expect(directory.result.structuredContent).toEqual({ knowledge_bases: [{ id: "kb-a", name: "我的测试2" }], total: 1 });
  expect(JSON.stringify(directory)).not.toContain("另一组织私有库");
  expect((await invoke(f, "delete_document")).error).toBeDefined();
});

test("official search pins library scope, preserves native fields and rejects foreign results", async () => {
  const f = fixture();
  expect((await invoke(f, "search_knowledge", { query: "q", knowledge_base_ids: ["kb-b"] })).error).toBeDefined();
  expect((await invoke(f, "search_knowledge", { query: "q", mode: "keyword" })).error).toBeDefined();
  expect(f.calls).toHaveLength(0);
  const result = await invoke(f, "search_knowledge", { query: "q", knowledge_base_ids: ["我的测试2"] });
  expect(f.calls[0]?.args).toMatchObject({ query: "q", knowledge_base_ids: ["kb-a"], mode: "semantic" });
  expect(result.result.structuredContent.results[0]).toMatchObject({ knowledge_id: "doc-a", chunk_id: "chunk-a" });
  expect(JSON.stringify(result)).not.toContain("native.example");
  f.foreign(); expect((await invoke(f, "search_knowledge", { query: "q" })).error).toBeDefined();
});

test("official reading rejects foreign documents, preserves pagination and checks in-flight source changes", async () => {
  const f = fixture();
  expect((await invoke(f, "read_document", { knowledge_id: "doc-b" })).error).toBeDefined();
  expect(f.calls).toHaveLength(0);
  const result = await invoke(f, "read_document", { knowledge_id: "doc-a", offset: 0, limit: 1 });
  expect(result.result.structuredContent.next_offset).toBe(1);
  expect(JSON.stringify(result)).not.toContain("private-download");
  expect((await invoke(f, "read_document", { knowledge_id: "doc-same-library" })).error).toBeDefined();
  f.duringCall(f.changeDocument);
  expect((await invoke(f, "read_document", { knowledge_id: "doc-a" })).error).toBeDefined();
});

test("official document lists reject foreign selectors and document rows", async () => {
  const f = fixture();
  expect((await invoke(f, "list_documents", { knowledge_base_id: "kb-b" })).error).toBeDefined();
  const result = await invoke(f, "list_documents", { knowledge_base_id: "我的测试2" });
  expect(result.result.structuredContent.documents).toHaveLength(1);
  expect(f.calls[0]?.args.knowledge_base_id).toBe("kb-a");
  f.foreign(); expect((await invoke(f, "list_documents", { knowledge_base_id: "kb-a" })).error).toBeDefined();
});

test("official forwarding rechecks membership and Agent selection at delivery with no legacy fallback", async () => {
  const f = fixture(); expect((await f.call("tools/list", {}, "bad")).status).toBe(403);
  f.unselect(); expect((await f.call("tools/list", {}, "member", agentId)).status).toBe(403);
  f.duringCall(f.deny);
  const result = await invoke(f, "search_knowledge", { query: "q" });
  expect(result.error).toBeDefined(); expect(JSON.stringify(result)).not.toContain("Current evidence");
  expect((await f.call("tools/list")).status).toBe(403);
  const unconfigured = createKnowledgeRuntime({ access: async () => scope }, f.service, f.engine, null);
  expect((await unconfigured.request(new Request("https://platform.example", { method: "POST" }), versionId)).status).toBe(503);
});
