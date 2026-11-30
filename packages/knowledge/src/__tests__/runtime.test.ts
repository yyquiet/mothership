import { expect, test } from "bun:test";
import { createKnowledgeRuntime } from "../services/runtime";
import type { createKnowledgeService } from "../services/knowledge";
import { createKnowledgeModule, type KnowledgeDependencies } from "../index";
const versionId = crypto.randomUUID(), agentId = crypto.randomUUID(), scope = { organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() };
function fixture() {
  let visible = true, selected = true;
  const service = { visible: async () => visible ? { version: { definition: { instanceId: "native", knowledgeBaseId: "kb-a" } } } : null,
    policyVisible: async () => visible ? { version: { definition: { instanceId: "native", knowledgeBaseId: "kb-a" } } } : null,
    reader: { list: async () => ({ items: [], total: 0, page: 1, pageSize: 20 }), search: async () => { visible = false; return [{ content: "should not escape" }]; } },
  } as unknown as ReturnType<typeof createKnowledgeService>;
  const runtime = createKnowledgeRuntime({ access: async request => request.headers.get("Authorization") === "Bearer member" ? scope : null, authorizeAgent: async () => selected }, service);
  const call = (method: string, params: unknown = {}, token = "member", agent?: string) => runtime.request(new Request("https://platform.example/api/runtime/knowledge/" + versionId, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(agent ? { "x-mothership-agent-version": agent } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), versionId);
  return { call, deny: () => { visible = false; }, unselect: () => { selected = false; } };
}
test("stateless knowledge MCP exposes exactly the three read-only tools and rejects write/foreign-library arguments", async () => {
  const f = fixture(), listed = await f.call("tools/list"), listing = await listed.json() as { result: { tools: { name: string }[] } };
  expect(listed.status).toBe(200); expect(listing.result.tools.map(row => row.name)).toEqual(["search_knowledge", "list_documents", "read_document"]);
  const unknown = await (await f.call("tools/call", { name: "delete_document", arguments: { documentId: "doc" } })).json() as { error: unknown };
  expect(unknown.error).toBeDefined();
  const foreign = await (await f.call("tools/call", { name: "search_knowledge", arguments: { query: "q", knowledgeBaseId: "foreign" } })).json() as { error: unknown };
  expect(foreign.error).toBeDefined();
});
test("runtime checks bearer membership and Agent selection on every request and suppresses results if access is revoked in flight", async () => {
  const f = fixture(); expect((await f.call("tools/list", {}, "bad")).status).toBe(403);
  f.unselect(); expect((await f.call("tools/list", {}, "member", agentId)).status).toBe(403);
  const response = await f.call("tools/call", { name: "search_knowledge", arguments: { query: "q" } });
  const result = await response.text(); expect(result).not.toContain("should not escape"); expect(result).toContain("error");
  expect((await f.call("tools/list")).status).toBe(403);
});
test("unconfigured knowledge starts without touching the engine, denies ordinary management, and reports no native SSO", async () => {
  let admin = true;
  const module = createKnowledgeModule({ db: {}, config: null, access: async () => null,
    identity: { actor: async () => ({ userId: "user", email: "user@example.test", platformAdmin: admin }), activeMember: async () => true } } as unknown as KnowledgeDependencies);
  const get = () => module.plugin.handle(new Request("https://platform.example/api/knowledge/service"));
  expect(await (await get()).json()).toMatchObject({ configured: false, state: "unconfigured", sso: "disabled" });
  admin = false; expect((await get()).status).toBe(403);
  await module.close();
});
