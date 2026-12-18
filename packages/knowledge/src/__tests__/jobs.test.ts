import { knowledgePermissions } from "./permissions";
import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { createKnowledgeModule, type KnowledgeDependencies } from "../index";
import { createWeKnoraEngine } from "../adapters/weknora";
import { createKnowledgeRepository } from "../repositories/knowledge";
import { createKnowledgeService } from "../services/knowledge";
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
  const singleReadNotFound = new Set<string>();
  let batchFailureStatus: number | undefined;
  let uploads = 0, deletes = 0, creates = 0, failDeleteStatus: number | undefined, rejectUpload = false, uploadStatus = "processing";
  let beforeCreate: (() => Promise<void>) | undefined;
  let beforePatch: (() => Promise<void>) | undefined;
  let createdName: string | undefined;
  const patchedNames: string[] = [];
  const server = Bun.serve({ port: 0, async fetch(request) {
    const uri = new URL(request.url), path = uri.pathname;
    if (path === "/api/v1/knowledge-bases" && request.method === "POST") {
      creates++;
      await beforeCreate?.();
      if (beforePatch) {
        createdName = (await request.json()).name;
        return Response.json({ success: true, data: { id: "created", tenant_id: 7, name: createdName, type: "document" } });
      }
      return Response.json({ success: false }, { status: 503 });
    }
    if (path === "/api/v1/knowledge-bases/created") {
      if (request.method === "PATCH") {
        const { name } = await request.json();
        patchedNames.push(name);
        await beforePatch?.();
        createdName = name;
      }
      return Response.json({ success: true, data: { id: "created", tenant_id: 7, name: createdName, type: "document" } });
    }
    if (path === "/api/v1/knowledge-bases/created/knowledge") return Response.json({ success: true, data: [], total: 0 });
    if (path === "/api/v1/knowledge-bases/library") return Response.json({ success: true, data: { id: "library", tenant_id: 7, name: "Library", type: "document", description: "" } });
    if (path.endsWith("/knowledge/file")) { uploads++; if (rejectUpload) { rejectUpload = false; return Response.json({ success: false }, { status: 409 }); } const value = document("new", uploadStatus); documents.set("new", value); return Response.json({ success: true, data: value }); }
    if (path === "/api/v1/knowledge-bases/library/knowledge") {
      const rows = [...documents.values()].filter(row => !uri.searchParams.get("parse_status") || row.parse_status === uri.searchParams.get("parse_status"));
      return Response.json({ success: true, data: rows, total: rows.length });
    }
    if (path === "/api/v1/knowledge/batch") {
      if (batchFailureStatus) return Response.json({ success: false }, { status: batchFailureStatus });
      const rows = uri.searchParams.getAll("ids").map(id => documents.get(id));
      return Response.json({ success: true, data: rows.filter(row => row?.knowledge_base_id === uri.searchParams.get("kb_id")) });
    }
    if (path.startsWith("/api/v1/knowledge/")) {
      const id = path.split("/").at(-1)!, row = documents.get(id);
      if (request.method === "DELETE") {
        deletes++;
        if (failDeleteStatus) {
          const status = failDeleteStatus;
          failDeleteStatus = undefined;
          return Response.json({ success: false }, { status });
        }
        if (row) row.parse_status = "deleting";
        return Response.json({ success: true, data: { task_id: "native-task" } });
      }
      return row && !singleReadNotFound.has(id) ? Response.json({ success: true, data: row }) : Response.json({ success: false }, { status: 404 });
    }
    return Response.json({ success: false }, { status: 404 });
  } }); servers.push(server);
  const deps = { db: db!, identity: { activePlatformPermission: async () => true, activeMember: async () => actor, requireOrg: async () => ({}), actor: async () => actor }, access: async () => null,
    config: { baseURL: new URL(server.url), frontendURL: new URL("https://native.example"), key: "secret", workspaceId: "7", instanceId } } as unknown as KnowledgeDependencies;
  const module = createKnowledgeModule(deps), entry = await module.service.associate(actor, { knowledgeBaseId: "library", requestId: crypto.randomUUID() });
  return { actor, module, entry, documents, deps, singleReadNotFound, uploads: () => uploads, deletes: () => deletes,
    creates: () => creates, onCreate: (action: () => Promise<void>) => { beforeCreate = action; },
    patchedNames, onPatch: (action: () => Promise<void>) => { beforePatch = action; },
    completeUploads: () => { uploadStatus = "completed"; },
    failBatchReads: (status?: number) => { batchFailureStatus = status; },
    failNextDelete: (status = 500) => { failDeleteStatus = status; }, rejectNextUpload: () => { rejectUpload = true; } };
}
test.skipIf(!db)("a live creation owns its request while an interrupted claim becomes unconfirmed without posting again", async () => {
  const f = await fixture();
  const active = { name: "Active creation", requestId: crypto.randomUUID() };
  const sent = Promise.withResolvers<void>(), respond = Promise.withResolvers<void>();
  f.onCreate(() => { sent.resolve(); return respond.promise; });
  const first = f.module.service.create(f.actor, active).catch((error: unknown) => error);
  try {
    const outcome = await Promise.race([sent.promise.then(() => "sent"), first]);
    expect(outcome).toBe("sent");
    const peer = createKnowledgeModule(f.deps);
    await expect(peer.service.create(f.actor, active)).rejects.toMatchObject({ code: "operation_pending" });
    expect(f.creates()).toBe(1);
  } finally { respond.resolve(); }
  expect(await first).toMatchObject({ code: "operation_unknown", status: 503 });

  const interrupted = { name: "Interrupted", requestId: crypto.randomUUID() };
  const fingerprint = createHash("sha256").update(JSON.stringify(interrupted)).digest("hex");
  await client!`insert into knowledge_operations (id, actor_id, fingerprint, kind)
    values (${interrupted.requestId}, ${f.actor.userId}, ${fingerprint}, 'create')`;
  const restarted = createKnowledgeModule(f.deps);
  await expect(restarted.service.create(f.actor, interrupted)).rejects.toMatchObject({ code: "operation_unknown", status: 409 });
  const [receipt] = await client!`select status from knowledge_operations where id=${interrupted.requestId}`;
  expect(receipt?.status).toBe("unknown");
  expect(f.creates()).toBe(1);
});

test.skipIf(!db)("retries during creation setup never overwrite edits to the attached library", async () => {
  const f = await fixture();
  const input = { name: "Initial name", requestId: crypto.randomUUID() };
  const patching = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  f.onPatch(() => { patching.resolve(); return resume.promise; });
  const first = f.module.service.create(f.actor, input);
  const peer = createKnowledgeModule(f.deps);
  try {
    expect(await Promise.race([patching.promise.then(() => "patching"), first.catch((error: unknown) => error)])).toBe("patching");
    await expect(peer.service.create(f.actor, input)).rejects.toMatchObject({ code: "operation_pending" });
  } finally { resume.resolve(); }
  const created = await first;
  const changed = await peer.service.patch(f.actor, created.id, {
    revision: created.revision, baseline: { name: input.name, description: "" }, name: "Edited name",
  });
  expect(changed.name).toBe("Edited name");
  expect(await peer.service.create(f.actor, input)).toMatchObject({ id: created.id, name: "Edited name" });
  expect(f.patchedNames).toEqual(["Initial name", "Edited name"]);
  expect(f.creates()).toBe(1);
});

test.skipIf(!db)("a late creation retry cannot reattach a library removed after the operation completed", async () => {
  const f = await fixture();
  f.onPatch(async () => {});
  const input = { name: "Initial name", requestId: crypto.randomUUID() };
  const assembly = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const repo = createKnowledgeRepository(db!);
  const lock = repo.lock;
  repo.lock = async (key, run) => {
    if (key.startsWith("binding:")) { assembly.resolve(); await resume.promise; }
    return lock(key, run);
  };
  const delayed = createKnowledgeService(f.deps, repo, createWeKnoraEngine(f.deps.config!));
  const first = delayed.create(f.actor, input).catch((error: unknown) => error);
  try {
    expect(await Promise.race([assembly.promise.then(() => "before assembly"), first])).toBe("before assembly");
    const finished = await f.module.service.create(f.actor, input);
    const edited = await f.module.service.patch(f.actor, finished.id, {
      revision: finished.revision, baseline: { name: input.name, description: "" }, name: "Edited name",
    });
    await f.module.service.remove(f.actor, edited.id, edited.revision);
  } finally { resume.resolve(); }
  expect(await first).toMatchObject({ code: "knowledge_binding_not_found", status: 404 });
  const receipt = await repo.operation(input.requestId);
  expect(receipt?.status).toBe("complete");
  expect((await repo.bindings()).some(row => row.instanceId === f.deps.config!.instanceId && row.knowledgeBaseId === "created")).toBe(false);
  expect(f.patchedNames).toEqual(["Initial name", "Edited name"]);
  expect(f.creates()).toBe(1);
});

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
test.skipIf(!db)("definitively rejected replacement cleanup resumes from the original persisted operation", async () => {
  const f = await fixture();
  const requestId = crypto.randomUUID();
  f.completeUploads();
  f.failNextDelete(409);
  const form = new FormData();
  form.set("requestId", requestId);
  form.set("file", new File(["new"], "replacement.txt"));
  const write = await f.module.plugin.handle(new Request(`http://localhost/api/knowledge/${f.entry.id}/documents/old/replace`, {
    method: "POST", headers: { Origin: "http://localhost" }, body: form,
  }));
  expect(write.status).toBe(202);
  expect(await write.json()).toMatchObject({ id: "new", status: "ready", processing: true });
  const restarted = createKnowledgeModule(f.deps);
  const status = async () => (await restarted.service.operations(f.actor, f.entry.id)).items.find(item => item.id === requestId)?.status;
  expect(await status()).toBe("uploaded");
  expect(f.deletes()).toBe(1);
  await restarted.reconcile();
  expect(await status()).toBe("deleting");
  expect(f.deletes()).toBe(2);
  f.documents.delete("old");
  await restarted.reconcile();
  expect(await status()).toBe("complete");
  expect((await restarted.service.entry(f.actor, f.entry.id)).maintenance).toBe(false);
  expect(f.uploads()).toBe(1);
});

test.skipIf(!db)("replacement cleanup waits for verification if the old document changed after a rejected delete", async () => {
  const f = await fixture();
  const requestId = crypto.randomUUID();
  await f.module.service.documentWrite(f.actor, f.entry.id, "replace", {
    requestId, documentId: "old", file: new File(["new"], "replacement.txt"),
  });
  f.documents.get("new")!.parse_status = "completed";
  f.failNextDelete(409);
  await f.module.reconcile();
  const operationUrl = `http://localhost/api/knowledge/${f.entry.id}/operations/${requestId}`;
  const review = () => f.module.plugin.handle(new Request(operationUrl));
  const resolve = (revision: number, originalStamp: string) => f.module.plugin.handle(new Request(`${operationUrl}/resolve`, {
    method: "POST", headers: { Origin: "http://localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ revision, decision: "verified", originalStamp }),
  }));
  const before = await review();
  expect(before.status).toBe(200);
  const original = await before.json();
  expect(original).toMatchObject({ operation: { id: requestId, status: "uploaded" }, original: { title: "old" } });
  const unrelated = `http://localhost/api/knowledge/${f.entry.id}/operations/${crypto.randomUUID()}`;
  expect((await f.module.plugin.handle(new Request(unrelated))).status).toBe(404);
  f.documents.get("old")!.updated_at = "2026-12-01T00:00:00Z";
  await f.module.reconcile();
  expect(f.deletes()).toBe(1);
  const entry = await f.module.service.entry(f.actor, f.entry.id);
  expect(entry.maintenance).toBe(true);
  const stale = await resolve(original.revision, original.original.stamp);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "source_conflict" });
  expect(f.deletes()).toBe(1);
  const after = await review();
  expect(after.status).toBe(200);
  const reviewed = await after.json();
  expect((await resolve(reviewed.revision, reviewed.original.stamp)).status).toBe(200);
  expect(f.deletes()).toBe(2);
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

test.skipIf(!db)("manual DELETE verification waits for native absence even when the reviewed version matches", async () => {
  const f = await fixture(), requestId = crypto.randomUUID();
  f.failNextDelete();
  await expect(f.module.service.documentWrite(f.actor, f.entry.id, "delete", { requestId, documentId: "old" })).rejects.toThrow();
  const path = `http://localhost/api/knowledge/${f.entry.id}/operations/${requestId}`;
  const review = async () => (await f.module.plugin.handle(new Request(path))).json();
  const resolve = (revision: number, originalStamp?: string) => f.module.plugin.handle(new Request(path + "/resolve", {
    method: "POST", headers: { Origin: "http://localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ revision, decision: "verified", originalStamp }),
  }));
  const before = await review();
  expect(before.original.title).toBe("old");
  expect((await resolve(before.revision)).status).toBe(409);
  f.documents.get("old")!.updated_at = "2026-12-01T00:00:00Z";
  const stale = await resolve(before.revision, before.original.stamp);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "knowledge_delete_confirmation_required" });
  expect(f.deletes()).toBe(1);
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(true);
  const after = await review();
  expect(after.revision).toBe(before.revision);
  const stillPresent = await resolve(after.revision, after.original.stamp);
  expect(stillPresent.status).toBe(409);
  expect(await stillPresent.json()).toMatchObject({ code: "knowledge_delete_confirmation_required" });
  expect(f.deletes()).toBe(1);
  f.documents.delete("old");
  const confirmed = await resolve(after.revision);
  expect(confirmed.status).toBe(200);
  expect(await confirmed.json()).toMatchObject({ status: "resolved" });
  expect(f.deletes()).toBe(1);
  expect((await f.module.service.entry(f.actor, f.entry.id)).maintenance).toBe(false);
});

test.skipIf(!db).each(["delete", "replace", "abandon"] as const)("%s recovery keeps maintenance when single-document lookup incorrectly returns 404", async kind => {
  const f = await fixture(), { actor, entry, module } = f;
  const requestId = crypto.randomUUID(), target = kind === "abandon" ? "new" : "old";
  const operation = async () => (await module.service.operations(actor, entry.id)).items.find(item => item.id === requestId);
  const currentEntry = () => module.service.entry(actor, entry.id);
  if (kind === "delete") {
    f.failNextDelete();
    await expect(module.service.documentWrite(actor, entry.id, "delete", { requestId, documentId: "old" }))
      .rejects.toMatchObject({ code: "operation_unknown" });
  } else {
    await module.service.documentWrite(actor, entry.id, "replace", { requestId, documentId: "old", file: new File(["new"], "new.txt") });
    f.documents.get("new")!.parse_status = "completed";
    if (kind === "abandon") {
      await module.service.resolveOperation(actor, entry.id, requestId, { revision: (await currentEntry()).revision, decision: "abandon" });
    } else await module.reconcile();
  }
  const pendingStatus = kind === "delete" ? "unknown" : kind === "replace" ? "deleting" : "abandoning";
  expect((await operation())?.status).toBe(pendingStatus);
  expect(f.deletes()).toBe(1);

  f.singleReadNotFound.add(target);
  const review = await module.service.reviewOperation(actor, entry.id, requestId);
  expect(review.original).toMatchObject({ title: "old" });
  const verify = () => module.service.resolveOperation(actor, entry.id, requestId, {
    revision: review.revision, decision: kind === "abandon" ? "abandon" : "verified",
  });
  await expect(verify()).rejects.toMatchObject({ status: 409, code: "knowledge_delete_confirmation_required" });
  await module.reconcile();
  expect((await operation())?.status).toBe(pendingStatus);

  f.failBatchReads(500);
  await expect(verify()).rejects.toMatchObject({ status: 503, code: "upstream_unavailable" });
  await module.reconcile();
  expect((await operation())?.status).toBe(pendingStatus);
  expect((await currentEntry()).maintenance).toBe(true);
  expect(f.deletes()).toBe(1);

  f.failBatchReads();
  f.documents.delete(target);
  if (kind === "replace") await module.reconcile();
  else await verify();
  expect((await operation())?.status).toBe(kind === "delete" ? "resolved" : kind === "replace" ? "complete" : "abandoned");
  expect((await currentEntry()).maintenance).toBe(false);
  expect(f.deletes()).toBe(1);
});

test.skipIf(!db)("a legacy replacement with a queued new-document delete cannot dispatch cleanup of the original", async () => {
  const f = await fixture(), { actor, entry, module } = f;
  const requestId = crypto.randomUUID();
  await module.service.documentWrite(actor, entry.id, "replace", { requestId, documentId: "old", file: new File(["new"], "new.txt") });
  // Older versions could persist uploaded after already queuing a delete of the new document.
  await client!`update knowledge_operations set marker = marker - 'deleteTarget' where id = ${requestId}`;
  f.documents.get("new")!.parse_status = "completed";
  const restarted = createKnowledgeModule(f.deps);
  const review = await restarted.service.reviewOperation(actor, entry.id, requestId);
  expect(review).toMatchObject({ deleteHistoryUnconfirmed: true, operation: { status: "uploaded" } });
  await restarted.reconcile();
  await expect(restarted.service.resolveOperation(actor, entry.id, requestId, { revision: review.revision, decision: "verified" }))
    .rejects.toMatchObject({ code: "knowledge_legacy_replacement_unconfirmed" });
  await expect(restarted.service.resolveOperation(actor, entry.id, requestId, { revision: review.revision, decision: "abandon", deleteTasksSettled: true }))
    .rejects.toMatchObject({ code: "knowledge_delete_confirmation_required" });
  expect(f.deletes()).toBe(0);
  expect((await restarted.service.entry(actor, entry.id)).maintenance).toBe(true);

  f.documents.delete("new");
  await restarted.reconcile();
  expect((await restarted.service.entry(actor, entry.id)).maintenance).toBe(true);
  const path = `http://localhost/api/knowledge/${entry.id}/operations/${requestId}/resolve`;
  const resolved = await restarted.plugin.handle(new Request(path, { method: "POST",
    headers: { Origin: "http://localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ revision: review.revision, decision: "abandon", deleteTasksSettled: true }) }));
  expect(resolved.status).toBe(200);
  expect(await resolved.json()).toMatchObject({ status: "abandoned" });
  expect(f.documents.has("old")).toBe(true);
  expect(f.deletes()).toBe(0);
  expect((await restarted.service.entry(actor, entry.id)).maintenance).toBe(false);
});

test.skipIf(!db).each(["replace", "abandon"] as const)("%s cleanup requires the retained document to be normally readable", async decision => {
  const f = await fixture(), { actor, entry, module } = f;
  const requestId = crypto.randomUUID(), keep = decision === "replace" ? "new" : "old", remove = decision === "replace" ? "old" : "new";
  const write = { requestId, documentId: "old", file: new File(["new"], "new.txt") };
  await module.service.documentWrite(actor, entry.id, "replace", write);
  f.documents.get("new")!.parse_status = "completed";
  const review = await module.service.reviewOperation(actor, entry.id, requestId);
  const resolve = () => module.service.resolveOperation(actor, entry.id, requestId, {
    revision: review.revision, decision: decision === "replace" ? "verified" : "abandon", originalStamp: review.original?.stamp,
  });
  f.singleReadNotFound.add(keep);
  if (decision === "replace") await module.reconcile();
  await expect(resolve()).rejects.toMatchObject({ code: decision === "replace" ? "knowledge_replacement_unreadable" : "knowledge_replacement_required" });
  expect(f.deletes()).toBe(0);

  f.singleReadNotFound.delete(keep);
  await resolve();
  expect(f.deletes()).toBe(1);
  f.documents.delete(remove);
  f.singleReadNotFound.add(keep);
  await module.reconcile();
  expect((await module.service.entry(actor, entry.id)).maintenance).toBe(true);
  f.singleReadNotFound.delete(keep);
  await module.reconcile();
  expect((await module.service.entry(actor, entry.id)).maintenance).toBe(false);
  expect(f.deletes()).toBe(1);
});

test.skipIf(!db)("a native permission rejection allows the same ordinary delete after access is restored", async () => {
  const f = await fixture(), { actor, entry, module } = f;
  const input = { requestId: crypto.randomUUID(), documentId: "old" };
  f.failNextDelete(403);
  await expect(module.service.documentWrite(actor, entry.id, "delete", input))
    .rejects.toMatchObject({ status: 403, code: "knowledge_delete_permission_denied" });
  expect((await module.service.operations(actor, entry.id)).items.find(item => item.id === input.requestId)?.status).toBe("rejected");
  expect((await module.service.entry(actor, entry.id)).maintenance).toBe(false);
  expect(await module.service.documentWrite(actor, entry.id, "delete", input)).toMatchObject({ id: "old", processing: true });
  expect(f.deletes()).toBe(2);
});

test.skipIf(!db)("an interrupted ordinary delete can dispatch once after a crash before recording its delete intent", async () => {
  const f = await fixture(), { actor, entry, module } = f;
  const input = { requestId: crypto.randomUUID(), documentId: "old" };
  const revision = (await module.service.store.recordExternalChange(actor, entry.id, entry.revision)).revision;
  const [row] = await client!`update knowledge_bindings set maintenance = true where resource_id = ${entry.id} returning id`;
  const marker = JSON.stringify({ bindingId: row!.id, instanceId: f.deps.config!.instanceId, knowledgeBaseId: "library", resourceRevision: revision });
  const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  await client!`insert into knowledge_operations (id, actor_id, fingerprint, kind, resource_id, target_id, marker)
    values (${input.requestId}, ${actor.userId}, ${fingerprint}, 'delete', ${entry.id}, ${input.documentId}, ${marker}::jsonb)`;
  const restarted = createKnowledgeModule(f.deps);
  expect(await restarted.service.documentWrite(actor, entry.id, "delete", input)).toMatchObject({ id: "old", processing: true });
  await restarted.reconcile();
  expect(f.deletes()).toBe(1);
  const [receipt] = await client!`select status, marker from knowledge_operations where id = ${input.requestId}`;
  expect(receipt).toMatchObject({ status: "deleting", marker: { deleteTarget: "original" } });
});
