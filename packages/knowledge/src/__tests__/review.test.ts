import { knowledgePermissions } from "./permissions";
import { afterAll, afterEach, expect, test } from "bun:test";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { createKnowledgeModule, type KnowledgeDependencies } from "../index";
const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const client = url ? postgres(url) : undefined, db = client ? drizzle(client) : undefined;
afterAll(() => client?.end());
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });
const original = "# Source\n\n[Link](https://example.test/a?q=1)\n\n![Image](https://example.test/p.png)\n\nOverlap stays only once.";
async function fixture() {
  const instanceId = crypto.randomUUID(), actor = { userId: "knowledge-review-" + instanceId, email: "review@example.test", platformAdmin: true, permissions: knowledgePermissions };
  await client!`insert into users (id,name,email,email_verified,active,created_at,updated_at) values (${actor.userId},'Knowledge review',${actor.userId + '@example.test'},true,true,now(),now())`;
  let name = "Original", description = "First description", active = true, libraryReads = 0, writes = 0, uploads = 0, failUpdate = false, skipUpdate = false;
  let pausePatch: (() => Promise<void>) | undefined, onLastDocument: (() => void) | undefined, onLibrary: (() => Promise<void>) | undefined;
  const documents = new Map<string, Record<string, unknown>>([["manual", { id: "manual", knowledge_base_id: "library", tenant_id: 7, type: "manual", title: "Title", parse_status: "completed", enable_status: "enabled", updated_at: "2026-11-30T00:00:00Z", metadata: { content: original, version: 1, updated_at: "2026-11-30T00:00:00Z" } }]]);
  const chunk = { id: "chunk", knowledge_id: "manual", knowledge_base_id: "library", tenant_id: 7, content: "redacted overlap chunk", is_enabled: true, index_status: "ready", content_revision: 1, updated_at: "2026-11-30T00:00:00Z" };
  let documentReads = 0;
  const server = Bun.serve({ port: 0, async fetch(request) {
    const uri = new URL(request.url), path = uri.pathname;
    if (path === "/mcp/endpoint") {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: number; method: string };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result = message.method === "initialize" ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "native-fixture", version: "1" } }
        : { content: [{ type: "text", text: "official result" }], structuredContent: { knowledge_base_id: "library", knowledge_id: "manual", chunks: [{ chunk_id: "chunk", knowledge_id: "manual", content: chunk.content }] } };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    }
    if (path === "/api/v1/knowledge-bases/library") {
      if (request.method === "PATCH") { const input = await request.json() as { name?: string; description?: string }; await pausePatch?.(); name = input.name ?? name; description = input.description ?? description; writes++; }
      else { libraryReads++; const hook = onLibrary; onLibrary = undefined; await hook?.(); }
      return Response.json({ success: true, data: { id: "library", tenant_id: 7, name, description, type: "document" } });
    }
    if (path === "/api/v1/knowledge-bases/library/knowledge/manual") return Response.json({ success: false }, { status: 500 });
    if (path.endsWith("/knowledge/file")) {
      uploads++; const form = await request.formData(), metadata = JSON.parse(String(form.get("metadata") ?? "{}"));
      const row = { id: "new", knowledge_base_id: "library", tenant_id: 7, type: "file", title: "new", parse_status: "processing", enable_status: "enabled", updated_at: "2026-11-30T01:00:00Z", metadata };
      documents.set("new", row); return Response.json({ success: false }, { status: 500 });
    }
    if (path === "/api/v1/knowledge-bases/library/knowledge") {
      const rows = [...documents.values()].filter(row => !uri.searchParams.get("parse_status") || row.parse_status === uri.searchParams.get("parse_status"));
      return Response.json({ success: true, data: rows, total: rows.length });
    }
    if (path === "/api/v1/knowledge/manual/manual") {
      if (skipUpdate) return Response.json({ success: false }, { status: 500 });
      const input = await request.json() as { title: string; content: string }; const row = documents.get("manual")!;
      row.title = input.title; row.metadata = { content: input.content, version: Number((row.metadata as { version: number }).version) + 1, updated_at: "2026-11-30T02:00:00Z" }; row.updated_at = "2026-11-30T02:00:00Z"; writes++;
      return failUpdate ? Response.json({ success: false }, { status: 500 }) : Response.json({ success: true, data: row });
    }
    if (path === "/api/v1/knowledge/batch") {
      const rows = uri.searchParams.getAll("ids").map(id => documents.get(id));
      return Response.json({ success: true, data: rows.filter(row => row?.knowledge_base_id === uri.searchParams.get("kb_id")) });
    }
    if (path.startsWith("/api/v1/knowledge/")) {
      const id = path.split("/").at(-1)!, row = documents.get(id);
      if (request.method === "DELETE") { documents.delete(id); return Response.json({ success: true, data: { task_id: "cleanup" } }); }
      documentReads++; onLastDocument?.();
      return row ? Response.json({ success: true, data: row }) : Response.json({ success: false }, { status: 404 });
    }
    if (path.startsWith("/api/v1/chunks/by-id/")) return Response.json({ success: true, data: chunk });
    if (path.startsWith("/api/v1/chunks/")) return Response.json({ success: true, data: [chunk], total: 1 });
    return Response.json({ success: false }, { status: 404 });
  } }); servers.push(server);
  const scope = { organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() };
  const deps = { db: db!, identity: { activePlatformPermission: async () => true, activeMember: async () => active ? actor : null, requireOrg: async () => ({}), actor: async () => actor }, access: async () => active ? scope : null,
    config: { baseURL: new URL(server.url), frontendURL: new URL("https://native.example"), key: "secret", workspaceId: "7", instanceId, mcp: { endpointId: "endpoint", token: "fixture-mcp-token" } } } as unknown as KnowledgeDependencies;
  const module = createKnowledgeModule(deps), entry = await module.service.associate(actor, { knowledgeBaseId: "library", requestId: crypto.randomUUID() });
  const get = () => module.service.entry(actor, entry.id);
  return { deps, module, actor, entry, documents, get, scope, original, counts: () => ({ libraryReads, writes, uploads }),
    nativeName: (value: string) => { name = value; }, nativeDescription: (value: string) => { description = value; },
    pause: (fn: () => Promise<void>) => { pausePatch = fn; }, failTextResponse: () => { failUpdate = true; },
    rejectTextWithoutExecution: () => { skipUpdate = true; },
    revokeAtDocumentDelivery: () => { documentReads = 0; onLastDocument = () => { if (documentReads >= 2) active = false; }; },
    onNextLibrary: (hook: () => Promise<void>) => { onLibrary = hook; },
    deactivate: () => { active = false; },
  };
}
test.skipIf(!db)("I1 administrator text source is lossless and rejects a changed native source stamp", async () => {
  const f = await fixture(), draft = await f.module.service.textDraft(f.actor, f.entry.id, "manual");
  expect(draft.content).toBe(original);
  await f.module.service.documentWrite(f.actor, f.entry.id, "text-update", { requestId: crypto.randomUUID(), documentId: "manual", title: "Only title", content: draft.content, stamp: draft.stamp });
  expect((f.documents.get("manual")!.metadata as { content: string }).content).toBe(original);
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "text-update", { requestId: crypto.randomUUID(), documentId: "manual", title: "Stale", content: "lost links", stamp: draft.stamp })).rejects.toThrow("changed");
});
test.skipIf(!db)("I4 library PATCH reserves revision, checks edited-field baselines and preserves unedited native changes", async () => {
  const f = await fixture(), first = await f.get();
  f.nativeDescription("Changed natively");
  const changed = await f.module.service.patch(f.actor, f.entry.id, { revision: first.revision, baseline: { name: "Original", description: "First description" }, name: "Platform name" });
  expect(changed.revision).toBeGreaterThan(first.revision); expect(changed.source?.description).toBe("Changed natively");
  await expect(f.module.service.patch(f.actor, f.entry.id, { revision: first.revision, baseline: { name: "Original", description: "First description" }, name: "Stale" })).rejects.toThrow("revision");
  f.nativeName("Native name");
  await expect(f.module.service.patch(f.actor, f.entry.id, { revision: changed.revision, baseline: { name: "Platform name", description: "Changed natively" }, name: "Overwrite" })).rejects.toThrow("changed");
});
test.skipIf(!db)("I3 transactional dependency projection observes the supplied connection and performs no native I/O", async () => {
  const f = await fixture(); let entry = await f.get(); entry = await f.module.service.setEnabled(f.actor, entry.id, true, entry.revision);
  const before = f.counts().libraryReads;
  await db!.transaction(async connection => {
    await connection.execute(sql`update knowledge_bindings set maintenance=true where resource_id=${entry.id}`);
    expect(await f.module.service.currentVersion(entry.id, connection)).toBeNull();
    await f.module.service.list(f.actor, connection);
  });
  expect(f.counts().libraryReads).toBe(before);
});
test.skipIf(!db)("I3 a single-connection transaction resolves knowledge dependencies without acquiring a second connection", async () => {
  const f = await fixture(); let entry = await f.get(); entry = await f.module.service.setEnabled(f.actor, entry.id, true, entry.revision);
  const singleClient = postgres(url!, { max: 1 }), singleDB = drizzle(singleClient), module = createKnowledgeModule({ ...f.deps, db: singleDB });
  const before = f.counts().libraryReads; let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([singleDB.transaction(async connection => {
      expect(await module.service.currentVersion(entry.id, connection)).not.toBeNull();
      expect(await module.service.list(f.actor, connection)).toEqual(expect.arrayContaining([expect.objectContaining({ id: entry.id })]));
    }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Connection projection timed out")), 1500); })]);
    expect(f.counts().libraryReads).toBe(before);
  } finally { if (timer) clearTimeout(timer); await singleClient.end({ timeout: 0 }); }
});
test.skipIf(!db)("I2 real stateless MCP reads have only initial native health I/O and final local policy checks", async () => {
  const f = await fixture(); let entry = await f.get(); entry = await f.module.service.setEnabled(f.actor, entry.id, true, entry.revision); entry = await f.module.service.setOrganizations(f.actor, entry.id, null, entry.revision);
  const call = () => f.module.plugin.handle(new Request("https://platform.example/api/v1/runtime/knowledge/" + entry.currentVersionId, { method: "POST", headers: { Authorization: "Bearer member", "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_document", arguments: { knowledge_id: "manual" } } }) }));
  const before = f.counts().libraryReads, response = await call();
  expect(await response.text()).toContain("redacted overlap chunk"); expect(f.counts().libraryReads - before).toBe(1);
  f.revokeAtDocumentDelivery();
  expect(await (await call()).text()).not.toContain("redacted overlap chunk");
});
test.skipIf(!db)("I2 native latency never preserves a stale grant, active membership or maintenance snapshot", async () => {
  for (const reason of ["grant", "member", "maintenance"] as const) {
    const f = await fixture(); let entry = await f.get(); entry = await f.module.service.setEnabled(f.actor, entry.id, true, entry.revision); entry = await f.module.service.setOrganizations(f.actor, entry.id, null, entry.revision);
    f.onNextLibrary(async () => {
      if (reason === "grant") await f.module.service.store.setOrganizations(f.actor, entry.id, [], entry.revision);
      if (reason === "member") f.deactivate();
      if (reason === "maintenance") await client!`update knowledge_bindings set maintenance=true where resource_id=${entry.id}`;
    });
    const response = await f.module.plugin.handle(new Request("https://platform.example/api/v1/runtime/knowledge/" + entry.currentVersionId, { method: "POST", headers: { Authorization: "Bearer member", "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_document", arguments: { knowledge_id: "manual" } } }) }));
    expect(await response.text()).not.toContain("redacted overlap chunk");
  }
});
test.skipIf(!db)("I5 unknown text result can be verified after native completion and releases the barrier", async () => {
  const f = await fixture(), draft = await f.module.service.textDraft(f.actor, f.entry.id, "manual"); f.failTextResponse();
  const requestId = crypto.randomUUID();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "text-update", { requestId, documentId: "manual", title: "New title", content: "new body", stamp: draft.stamp })).rejects.toThrow();
  expect((await f.get()).maintenance).toBe(true);
  const operations = await f.module.service.operations(f.actor, f.entry.id); expect(operations.items.find(row => row.id === requestId)?.status).toBe("unknown");
  await f.module.service.resolveOperation(f.actor, f.entry.id, requestId, { revision: (await f.get()).revision, decision: "verified" });
  expect((await f.get()).maintenance).toBe(false); expect(f.counts().writes).toBe(1);
});
test.skipIf(!db)("I6 unknown replacement prevents unlink and validates the actual new document before resuming", async () => {
  const f = await fixture(), requestId = crypto.randomUUID();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "replace", { requestId, documentId: "manual", file: new File(["new"], "new.txt") })).rejects.toThrow();
  await expect(f.module.service.remove(f.actor, f.entry.id, (await f.get()).revision)).rejects.toThrow("unfinished");
  await expect(f.module.service.resolveOperation(f.actor, f.entry.id, requestId, { revision: (await f.get()).revision, decision: "verified", upstreamId: "new" })).rejects.toThrow("processing");
  f.documents.get("new")!.parse_status = "completed";
  const reviewed = await f.module.service.reviewOperation(f.actor, f.entry.id, requestId);
  await f.module.service.resolveOperation(f.actor, f.entry.id, requestId, {
    revision: reviewed.revision, decision: "verified", upstreamId: "new", originalStamp: reviewed.original!.stamp,
  });
  expect(f.documents.has("manual")).toBe(false); expect(f.counts().uploads).toBe(1); expect((await f.get()).maintenance).toBe(false);
});
test.skipIf(!db)("I4/I6 concurrent remote PATCH and physical unlink share one native binding lock", async () => {
  const f = await fixture(), entry = await f.get(); let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; }), resume = new Promise<void>(resolve => { release = resolve; });
  f.pause(async () => { entered(); await resume; });
  const input = { revision: entry.revision, baseline: { name: "Original", description: "First description" }, name: "Winner" };
  const first = f.module.service.patch(f.actor, entry.id, input); await waiting;
  await expect(f.module.service.patch(f.actor, entry.id, { ...input, name: "Loser" })).rejects.toThrow("busy");
  await expect(f.module.service.remove(f.actor, entry.id, entry.revision)).rejects.toThrow("busy");
  release(); const saved = await first; expect(saved.name).toBe("Winner"); expect(f.counts().writes).toBe(1);
});
test.skipIf(!db)("I5 restart reconciles a started write with changed native generation without replaying the body", async () => {
  const f = await fixture(), draft = await f.module.service.textDraft(f.actor, f.entry.id, "manual"), requestId = crypto.randomUUID(); f.failTextResponse();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "text-update", { requestId, documentId: "manual", title: "Restart", content: "new native body", stamp: draft.stamp })).rejects.toThrow();
  await client!`update knowledge_operations set status='started' where id=${requestId}`;
  const restarted = createKnowledgeModule(f.deps); await restarted.reconcile();
  expect((await restarted.service.operations(f.actor, f.entry.id)).items.find(row => row.id === requestId)?.status).toBe("resolved");
  expect((await restarted.service.entry(f.actor, f.entry.id)).maintenance).toBe(false); expect(f.counts().writes).toBe(1);
});
test.skipIf(!db)("I5 a write not executed upstream remains unknown until a verified safe abandonment advances revision", async () => {
  const f = await fixture(), draft = await f.module.service.textDraft(f.actor, f.entry.id, "manual"), requestId = crypto.randomUUID(); f.rejectTextWithoutExecution();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "text-update", { requestId, documentId: "manual", title: "Not executed", content: "lost response", stamp: draft.stamp })).rejects.toThrow();
  await f.module.reconcile(); expect((await f.get()).maintenance).toBe(true);
  let entry = await f.get();
  await expect(f.module.service.resolveOperation(f.actor, entry.id, requestId, { revision: entry.revision, decision: "verified" })).rejects.toThrow("unchanged");
  const resolved = await f.module.service.resolveOperation(f.actor, entry.id, requestId, { revision: entry.revision, decision: "abandon" });
  expect(resolved.status).toBe("abandoned"); const latest = await f.get(); expect(latest.maintenance).toBe(false); expect(latest.revision).toBeGreaterThan(entry.revision);
  expect((f.documents.get("manual")!.metadata as { content: string }).content).toBe(original); expect(f.counts().writes).toBe(0);
});
test.skipIf(!db)("I5 safe replacement abandonment removes only the proved newly created document and preserves the original", async () => {
  const f = await fixture(), requestId = crypto.randomUUID();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "replace", { requestId, documentId: "manual", file: new File(["new"], "new.txt") })).rejects.toThrow();
  f.documents.set("unrelated", { ...f.documents.get("new")!, id: "unrelated", parse_status: "completed", metadata: { _mothership_operation: crypto.randomUUID() } });
  await expect(f.module.service.resolveOperation(f.actor, f.entry.id, requestId, { revision: (await f.get()).revision, decision: "abandon", upstreamId: "unrelated" })).rejects.toThrow("identity");
  f.documents.get("new")!.parse_status = "completed";
  const resolved = await f.module.service.resolveOperation(f.actor, f.entry.id, requestId, { revision: (await f.get()).revision, decision: "abandon", upstreamId: "new" });
  expect(resolved.status).toBe("abandoned"); expect(f.documents.has("manual")).toBe(true); expect(f.documents.has("new")).toBe(false); expect(f.documents.has("unrelated")).toBe(true);
  expect((await f.get()).maintenance).toBe(false); expect(f.counts().uploads).toBe(1);
});
test.skipIf(!db)("I6 an idle binding may be unlinked when its optional engine is disabled without contacting that engine", async () => {
  const f = await fixture(), entry = await f.get(), before = f.counts().libraryReads;
  const disabled = createKnowledgeModule({ ...f.deps, config: null });
  expect(await disabled.service.remove(f.actor, entry.id, entry.revision)).toEqual({ id: entry.id });
  expect(f.counts().libraryReads).toBe(before);
});
test.skipIf(!db)("I5 abandoning an unexecuted new text stops tracking without inventing an upstream ID or reporting success", async () => {
  const f = await fixture(), requestId = crypto.randomUUID();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "text", { requestId, title: "Not created", content: "No native record" })).rejects.toThrow();
  const entry = await f.get();
  const resolved = await f.module.service.resolveOperation(f.actor, entry.id, requestId, { revision: entry.revision, decision: "abandon" });
  expect(resolved.status).toBe("abandoned"); expect(resolved.upstreamId).toBeUndefined(); expect(f.counts().writes).toBe(0);
  expect((await f.get()).revision).toBeGreaterThan(entry.revision);
  expect(await f.module.service.remove(f.actor, entry.id, (await f.get()).revision)).toEqual({ id: entry.id });
});
test.skipIf(!db)("I5 abandoning an ambiguous new file preserves the possible native file even while processing", async () => {
  const f = await fixture(), requestId = crypto.randomUUID();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "file", { requestId, file: new File(["append"], "append.txt") })).rejects.toThrow();
  const resolved = await f.module.service.resolveOperation(f.actor, f.entry.id, requestId, { revision: (await f.get()).revision, decision: "abandon" });
  expect(resolved.status).toBe("abandoned"); expect(f.documents.has("new")).toBe(true); expect(f.documents.get("new")!.parse_status).toBe("processing");
  expect(f.documents.has("manual")).toBe(true); expect(f.counts().uploads).toBe(1); expect((await f.get()).maintenance).toBe(false);
});
