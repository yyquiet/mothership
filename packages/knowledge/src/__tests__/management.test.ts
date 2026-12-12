import { knowledgePermissions } from "./permissions";
import { afterAll, afterEach, expect, test } from "bun:test";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { createKnowledgeModule, type KnowledgeDependencies } from "../index";
const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const client = url ? postgres(url) : undefined;
const db = client ? drizzle(client) : undefined;
afterAll(() => client?.end());
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });
const kb = (id: string, name = "Native title") => ({ id, name, description: "", type: "document", tenant_id: 7 });
function setup(options: { failDuplicate?: boolean; failCreate?: boolean } = {}) {
  const id = crypto.randomUUID(), actor = { userId: "knowledge-test-" + id, email: "test@example.test", platformAdmin: true, permissions: knowledgePermissions };
  let duplicates = 0, creates = 0, name = "Native title";
  const impacts: unknown[] = [];
  const server = Bun.serve({ port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/v1/knowledge-bases" && request.method === "POST") { creates++; if (options.failCreate) return Response.json({ error: "ambiguous" }, { status: 500 }); const input = await request.json() as { name: string }; name = input.name; return Response.json({ success: true, data: kb(id + "-default", name) }); }
    if (path.endsWith("duplicate")) { duplicates++; if (options.failDuplicate) return Response.json({ error: "ambiguous" }, { status: 500 }); return Response.json({ success: true, data: { source_id: id, target_id: id + "-copy", knowledge_base: kb(id + "-copy") } }); }
    if (request.method === "PATCH") { const value = await request.json() as { name?: string }; name = value.name ?? name; return Response.json({ success: true, data: kb(id, name) }); }
    if (path.endsWith("/knowledge")) return Response.json({ success: true, data: [], total: 0, page: 1, page_size: 20 });
    return Response.json({ success: true, data: kb(path.split("/").at(-1)!, name) });
  } }); servers.push(server);
  const deps = { db: db!, identity: { activePlatformPermission: async () => true, activeMember: async () => actor, requireOrg: async () => ({}), actor: async () => actor }, access: async () => ({ organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() }),
    dependencyImpact: async (...args: unknown[]) => { impacts.push(args); return []; },
    config: { baseURL: new URL(server.url), frontendURL: new URL("https://native.example"), key: "secret", workspaceId: "7", instanceId: id } } as unknown as KnowledgeDependencies;
  return { actor, id, module: createKnowledgeModule(deps), impacts, duplicates: () => duplicates, creates: () => creates, rename: (value: string) => { name = value; } };
}
// Publication audit owns its FK to identity; use one actual fixture account, not an invented user ID.
async function actorFor(f: ReturnType<typeof setup>) {
  await client!`insert into users (id,name,email,email_verified,active,created_at,updated_at) values (${f.actor.userId},'Knowledge test',${f.actor.userId + '@example.test'},true,true,now(),now())`;
}
test.skipIf(!db)("omitting the configuration template creates once with native defaults and no automatic grants", async () => {
  const f = setup(); await actorFor(f);
  const input = { name: "Default library", requestId: crypto.randomUUID() };
  const first = await f.module.service.create(f.actor, input);
  expect((await f.module.service.create(f.actor, input)).id).toBe(first.id);
  expect(f.creates()).toBe(1); expect(f.duplicates()).toBe(0);
  expect(first.enabled).toBe(false); expect(first.organizationIds).toEqual([]);
  expect(first.source?.name).toBe(input.name);
});
test.skipIf(!db)("an unknown default creation response is not replayed", async () => {
  const f = setup({ failCreate: true }); await actorFor(f);
  const input = { name: "Unknown default", requestId: crypto.randomUUID() };
  await expect(f.module.service.create(f.actor, input)).rejects.toThrow();
  await expect(f.module.service.create(f.actor, input)).rejects.toThrow("outcome is unknown");
  expect(f.creates()).toBe(1); expect(f.duplicates()).toBe(0);
});
test.skipIf(!db)("association is unique, idempotent, disabled/ungranted, and fresh names never overwrite the binding version", async () => {
  const f = setup(); await actorFor(f); const requestId = crypto.randomUUID();
  const first = await f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId });
  const repeat = await f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId });
  expect(repeat.id).toBe(first.id); expect(first.enabled).toBe(false); expect(first.organizationIds).toEqual([]);
  expect(first.versions[0]?.definition).toEqual({ instanceId: f.id, knowledgeBaseId: f.id });
  f.rename("Changed natively"); expect((await f.module.service.entry(f.actor, first.id)).name).toBe("Changed natively");
  await expect(f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId: crypto.randomUUID() })).rejects.toThrow("already associated");
  await f.module.service.remove(f.actor, first.id, repeat.revision);
  const relink = await f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId: crypto.randomUUID() });
  expect(relink.id).not.toBe(first.id); expect(relink.enabled).toBe(false);
});
test.skipIf(!db)("grant review delegates exact pinned knowledge versions and rejects a stale review", async () => {
  const f = setup(); await actorFor(f);
  const entry = await f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId: crypto.randomUUID() });
  expect(await f.module.service.impact(f.actor, entry.id, [], entry.revision)).toEqual([]);
  expect(f.impacts).toEqual([[f.actor, "knowledge", entry.versions.map(v => v.id), { organizationIds: [] }]]);
  await f.module.service.store.recordExternalChange(f.actor, entry.id, entry.revision);
  await expect(f.module.service.impact(f.actor, entry.id, [], entry.revision)).rejects.toThrow("revision");
});
test.skipIf(!db)("ambiguous duplicate is not replayed with the same request ID", async () => {
  const f = setup({ failDuplicate: true }); await actorFor(f);
  const input = { templateId: f.id, name: "Copy", requestId: crypto.randomUUID() };
  await expect(f.module.service.create(f.actor, input)).rejects.toThrow();
  await expect(f.module.service.create(f.actor, input)).rejects.toThrow("outcome is unknown");
  expect(f.duplicates()).toBe(1);
});
test.skipIf(!db)("native management fallback is a fixed configured frontend URL without shared credentials", async () => {
  const f = setup(); await actorFor(f);
  const entry = await f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId: crypto.randomUUID() });
  expect(await f.module.service.native(f.actor, entry.id)).toEqual({ url: `https://native.example/platform/knowledge-bases/${f.id}` });
  expect(await f.module.service.native(f.actor)).toEqual({ url: "https://native.example/platform/knowledge-bases" });
  await expect(f.module.service.native({ ...f.actor, platformAdmin: false, permissions: {} }, entry.id)).rejects.toMatchObject({ status: 403 });
});
test.skipIf(!db)("concurrent associations produce exactly one disabled platform binding without exhausting the connection pool", async () => {
  const f = setup(); await actorFor(f);
  const attempts = await Promise.allSettled(Array.from({ length: 12 }, () => f.module.service.associate(f.actor, { knowledgeBaseId: f.id, requestId: crypto.randomUUID() })));
  expect(attempts.filter(row => row.status === "fulfilled")).toHaveLength(1);
  expect((await f.module.service.list(f.actor)).filter(row => row.versions.some(version => version.definition.instanceId === f.id))).toHaveLength(1);
});
test.skipIf(!db)("duplicate creation request IDs never create multiple native libraries and cannot be reused for changed input", async () => {
  const f = setup(); await actorFor(f);
  const input = { templateId: f.id, name: "Copy", requestId: crypto.randomUUID() };
  const attempts = await Promise.allSettled([f.module.service.create(f.actor, input), f.module.service.create(f.actor, input)]);
  expect(attempts.filter(row => row.status === "fulfilled")).toHaveLength(1);
  const result = await f.module.service.create(f.actor, input);
  expect(f.duplicates()).toBe(1); expect(result.enabled).toBe(false);
  await expect(f.module.service.create(f.actor, { ...input, name: "Other" })).rejects.toThrow("already used");
});
