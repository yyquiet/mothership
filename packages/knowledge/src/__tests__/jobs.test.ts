import { knowledgePermissions } from "./permissions";
import { afterAll, afterEach, expect, test } from "bun:test";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { createKnowledgeModule, type KnowledgeDependencies } from "../index";
const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const client = url ? postgres(url) : undefined, db = client ? drizzle(client) : undefined;
afterAll(() => client?.end());
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });
async function fixture() {
  const instanceId = crypto.randomUUID(), actor = { userId: "knowledge-jobs-" + instanceId, email: "jobs@example.test", platformAdmin: true, permissions: knowledgePermissions };
  await client!`insert into users (id,name,email,email_verified,active,created_at,updated_at) values (${actor.userId},'Knowledge jobs',${actor.userId + '@example.test'},true,true,now(),now())`;
  const document = (id: string, status = "completed") => ({ id, knowledge_base_id: "library", tenant_id: 7, type: "file", title: id, file_name: id + ".txt", parse_status: status, enable_status: "enabled", updated_at: "2026-11-30T00:00:00Z" });
  const documents = new Map([ ["old", document("old")], ["second", document("second")] ]);
  let uploads = 0, deletes = 0, failDelete = false, rejectUpload = false;
  const server = Bun.serve({ port: 0, async fetch(request) {
    const uri = new URL(request.url), path = uri.pathname;
    if (path === "/api/v1/knowledge-bases/library") return Response.json({ success: true, data: { id: "library", tenant_id: 7, name: "Library", type: "document", description: "" } });
    if (path.endsWith("/knowledge/file")) { uploads++; if (rejectUpload) { rejectUpload = false; return Response.json({ success: false }, { status: 409 }); } const value = document("new", "processing"); documents.set("new", value); return Response.json({ success: true, data: value }); }
    if (path === "/api/v1/knowledge-bases/library/knowledge") {
      const rows = [...documents.values()].filter(row => !uri.searchParams.get("parse_status") || row.parse_status === uri.searchParams.get("parse_status"));
      return Response.json({ success: true, data: rows, total: rows.length });
    }
    if (path.startsWith("/api/v1/knowledge/")) {
      const id = path.split("/").at(-1)!, row = documents.get(id);
      if (request.method === "DELETE") { deletes++; if (failDelete) { failDelete = false; return Response.json({ success: false }, { status: 500 }); } if (row) row.parse_status = "deleting"; return Response.json({ success: true, data: { task_id: "native-task" } }); }
      return row ? Response.json({ success: true, data: row }) : Response.json({ success: false }, { status: 404 });
    }
    return Response.json({ success: false }, { status: 404 });
  } }); servers.push(server);
  const deps = { db: db!, identity: { activePlatformPermission: async () => true, activeMember: async () => actor, requireOrg: async () => ({}), actor: async () => actor }, access: async () => null,
    config: { baseURL: new URL(server.url), frontendURL: new URL("https://native.example"), key: "secret", workspaceId: "7", instanceId } } as unknown as KnowledgeDependencies;
  const module = createKnowledgeModule(deps), entry = await module.service.associate(actor, { knowledgeBaseId: "library", requestId: crypto.randomUUID() });
  return { actor, module, entry, documents, uploads: () => uploads, deletes: () => deletes, failNextDelete: () => { failDelete = true; }, rejectNextUpload: () => { rejectUpload = true; } };
}
test.skipIf(!db)("replacement uploads once, blocks reads while processing, and removes old content only after the new file is ready", async () => {
  const f = await fixture(), input = { requestId: crypto.randomUUID(), documentId: "old", file: new File(["new content"], "replacement.txt") };
  expect((await f.module.service.documentWrite(f.actor, f.entry.id, "replace", input))).toMatchObject({ id: "new", status: "processing" });
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(true); expect(f.deletes()).toBe(0);
  await f.module.service.documentWrite(f.actor, f.entry.id, "replace", input); expect(f.uploads()).toBe(1);
  f.documents.get("new")!.parse_status = "completed"; await f.module.reconcile(); expect(f.deletes()).toBe(1);
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(true);
  f.documents.delete("old"); await f.module.reconcile(); expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(false);
});
test.skipIf(!db)("failed replacement preserves original content and restores access without deleting the original", async () => {
  const f = await fixture(); await f.module.service.documentWrite(f.actor, f.entry.id, "replace", { requestId: crypto.randomUUID(), documentId: "old", file: new File(["new"], "new.txt") });
  f.documents.get("new")!.parse_status = "failed"; await f.module.reconcile();
  expect(f.documents.get("old")!.parse_status).toBe("completed"); expect(f.deletes()).toBe(0); expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(false);
});
test.skipIf(!db)("a maintenance rejection can retry the same request ID after the earlier deletion is confirmed", async () => {
  const f = await fixture();
  await f.module.service.documentWrite(f.actor, f.entry.id, "delete", { requestId: crypto.randomUUID(), documentId: "old" });
  const input = { requestId: crypto.randomUUID(), documentId: "second" };
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "delete", input)).rejects.toThrow("maintenance");
  f.documents.delete("old"); await f.module.reconcile();
  expect(await f.module.service.documentWrite(f.actor, f.entry.id, "delete", input)).toMatchObject({ id: "second", processing: true });
  expect(f.deletes()).toBe(2);
});
test.skipIf(!db)("ambiguous deletion stays blocked and reconciles the known target without repeating the deletion", async () => {
  const f = await fixture(), input = { requestId: crypto.randomUUID(), documentId: "old" }; f.failNextDelete();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "delete", input)).rejects.toThrow();
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(true);
  await f.module.reconcile(); expect(f.deletes()).toBe(1);
  f.documents.delete("old"); await f.module.reconcile();
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(false);
});
test.skipIf(!db)("a definite native upload conflict preserves the original and can safely retry the request ID", async () => {
  const f = await fixture(), input = { requestId: crypto.randomUUID(), documentId: "old", file: new File(["new"], "replacement.txt") };
  f.rejectNextUpload();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "replace", input)).rejects.toThrow("conflicts");
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(false);
  expect(await f.module.service.documentWrite(f.actor, f.entry.id, "replace", input)).toMatchObject({ id: "new", status: "processing" });
  expect(f.deletes()).toBe(0);
});
