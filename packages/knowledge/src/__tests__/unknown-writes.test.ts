import { expect, test } from "bun:test";
import { createKnowledgeService } from "../services/knowledge";
import { KnowledgeError, type KnowledgeDependencies, type KnowledgeEngine } from "../types";
import { knowledgePermissions } from "./permissions";

const actor = { userId: "admin", email: "admin@example.test", platformAdmin: true, permissions: knowledgePermissions };
const binding = { instanceId: "native", knowledgeBaseId: "kb" };

/** Exercise the real write/replay branches against a single operation and no external services. */
function fixture(error: Error, supported = true) {
  let writes = 0, maintenance = false;
  let operation: Record<string, unknown> | undefined;
  const write = async () => { writes++; throw error; };
  const missing = new Set<string>();
  const document = async (id: string) => {
    if (missing.has(id)) throw new KnowledgeError(404, "gone", "upstream_missing");
    return { libraryId: "kb", stamp: "original", readable: true, view: { id, status: "ready" } };
  };
  const engine = {
    createLibrary: write, duplicate: write, createText: write, library: async () => ({ supported }),
    document, findDocumentInLibrary: async (_libraryId: string, id: string) => missing.has(id) ? null : document(id),
    deleteDocument: write,
  } as unknown as KnowledgeEngine;
  const repo = {
    claim(input: { id: string }) {
      const fresh = !operation;
      operation ??= { ...input, status: "started", updatedAt: new Date() };
      return { fresh, operation };
    },
    retryRejectedCreate: () => {
      if (operation?.status !== "rejected") return;
      operation = { ...operation, status: "started" };
      return operation;
    },
    operation: () => operation,
    pending: () => operation ? [operation] : [],
    maintenance: (_: string, value: boolean) => { maintenance = value; },
    hasMaintenance: () => maintenance,
    updateOperation: (_: string, patch: object) => { operation = { ...operation, ...patch }; },
    finish: (_: string, _resource: string, status: string) => { operation = { ...operation, status }; maintenance = false; },
    binding: () => ({ ...binding, id: "association", maintenance }),
    reserve: () => ({ id: "association" }),
    lock: (_: string, run: () => Promise<unknown>) => run(),
  } as unknown as Parameters<typeof createKnowledgeService>[1];
  const service = createKnowledgeService({ config: binding } as unknown as KnowledgeDependencies, repo, engine);
  Object.assign(service.store, {
    get: async () => ({ revision: 2, versions: [], draft: { definition: binding } }),
    recordExternalChange: async () => ({ revision: 2 }),
  });
  return { service, engine, repo, missing, maintenance: () => maintenance, writes: () => writes, status: () => operation?.status };
}

test.each(["create", "duplicate", "text"])("an unconfirmed %s immediately asks for verification and does not replay", async kind => {
  const f = fixture(new KnowledgeError(503, "upstream-private-marker", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  const submit = () => kind === "text"
    ? f.service.documentWrite(actor, "resource", "text", { requestId, title: "T", content: "C" })
    : f.service.create(actor, { requestId, name: "Library", templateId: kind === "duplicate" ? "template" : undefined });
  const reason = { code: "operation_unknown", params: { reason: "UNCONFIRMED" } };
  await expect(submit()).rejects.toMatchObject({ ...reason, status: 503 });
  expect(f.status()).toBe("unknown");
  await expect(submit()).rejects.toMatchObject({ ...reason, status: 409 });
  expect(f.writes()).toBe(1);
});

test("preflight and definitive conflicts keep their own causes", async () => {
  const f = fixture(new Error(), false);
  await expect(f.service.create(actor, { requestId: crypto.randomUUID(), name: "Library", templateId: "template" }))
    .rejects.toMatchObject({ code: "knowledge_type_unsupported", status: 422 });
  expect(f.writes()).toBe(0);
  expect(f.status()).toBeUndefined();
  const conflict = fixture(new KnowledgeError(409, "conflict", "upstream_conflict"));
  await expect(conflict.service.documentWrite(actor, "resource", "text", { requestId: crypto.randomUUID() }))
    .rejects.toMatchObject({ code: "upstream_conflict", status: 409 });
  expect(conflict.status()).toBe("rejected");
});

test("a template read failure leaves the key available and an uncertain duplicate skips later preflight", async () => {
  const timeout = new KnowledgeError(503, "timeout", "upstream_unavailable");
  const f = fixture(timeout);
  const read = f.engine.library;
  let reads = 0;
  f.engine.library = async id => { if (++reads === 1) throw timeout; return read(id); };
  const input = { name: "Library", templateId: "template", requestId: crypto.randomUUID() };
  await expect(f.service.create(actor, input)).rejects.toBe(timeout);
  expect(f.status()).toBeUndefined();
  expect(f.writes()).toBe(0);
  await expect(f.service.create(actor, input)).rejects.toMatchObject({ code: "operation_unknown", status: 503 });
  await expect(f.service.create(actor, input)).rejects.toMatchObject({ code: "operation_unknown", status: 409 });
  expect([reads, f.writes()]).toEqual([2, 1]);
});

test("a created library keeps its original receipt when the follow-up patch is rejected", async () => {
  const conflict = new KnowledgeError(409, "conflict", "upstream_conflict");
  const f = fixture(conflict);
  const input = { name: "Library", requestId: crypto.randomUUID() };
  let creates = 0;
  const patched: string[] = [];
  f.engine.createLibrary = async () => { creates++; return "created-library"; };
  f.engine.patchLibrary = async id => { patched.push(id); throw conflict; };
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(f.service.create(actor, input)).rejects.toMatchObject({
      status: 409, code: "operation_unknown", params: { reason: "UNCONFIRMED" },
    });
  expect(await f.repo.operation(input.requestId)).toMatchObject({ status: "created", upstreamId: "created-library" });
  expect(creates).toBe(1);
  expect(patched).toEqual(["created-library", "created-library"]);
});

test("a definitive DELETE conflict releases maintenance and only explicit resubmission retries", async () => {
  const conflict = new KnowledgeError(409, "conflict", "upstream_conflict");
  const f = fixture(conflict);
  const input = { requestId: crypto.randomUUID(), documentId: "old" };
  const submit = () => f.service.documentWrite(actor, "resource", "delete", input);
  await expect(submit()).rejects.toBe(conflict);
  expect([f.status(), f.maintenance()]).toEqual(["rejected", false]);
  await f.service.reconcile();
  expect(f.writes()).toBe(1);
  await expect(submit()).rejects.toBe(conflict);
  expect(f.writes()).toBe(2);
});

test("unknown DELETE and legacy deleting rows only probe until absence is confirmed", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const input = { requestId: crypto.randomUUID(), documentId: "old" };
  const submit = () => f.service.documentWrite(actor, "resource", "delete", input);
  await expect(submit()).rejects.toMatchObject({ code: "operation_unknown", status: 503 });
  await f.service.reconcile();
  await expect(submit()).rejects.toMatchObject({ code: "operation_unknown", status: 409 });
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["unknown", true, 1]);
  await f.repo.updateOperation(input.requestId, { status: "deleting" });
  await f.service.reconcile();
  expect(await submit()).toMatchObject({ processing: true });
  expect(f.writes()).toBe(1);
  f.missing.add("old");
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["complete", false, 1]);
});

test("delete recovery cannot delete a new native version during a platform write", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  await expect(f.service.documentWrite(actor, "resource", "delete", { requestId, documentId: "old" }))
    .rejects.toMatchObject({ code: "operation_unknown" });
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  const original = f.engine.document;
  const record = f.service.store.recordExternalChange;
  let version = "original";
  f.engine.document = async id => ({ ...await original(id), stamp: version });
  f.service.store.recordExternalChange = async (...args) => {
    version = "updated-during-platform-write";
    return record(...args);
  };
  const deletedVersions: string[] = [];
  f.engine.deleteDocument = async () => { deletedVersions.push(version); };
  const verify = () => f.service.resolveOperation(actor, "resource", requestId, {
    revision: review.revision, decision: "verified", originalStamp: review.original!.stamp,
  });
  await expect(verify()).rejects.toMatchObject({ status: 409, code: "knowledge_delete_confirmation_required" });
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), version, deletedVersions]).toEqual(["unknown", true, "original", []]);
});

test("replacement cleanup dispatches once even when its receipt is lost", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  f.engine.upload = async () => f.engine.document("new");
  await expect(f.service.documentWrite(actor, "resource", "replace", {
    requestId: crypto.randomUUID(), documentId: "old", file: new File(["bytes"], "new.txt"),
  })).rejects.toMatchObject({ code: "operation_unknown" });
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["deleting", true, 1]);
});

test("replacement cleanup reads the survivor again after the first DELETE takes effect", async () => {
  const f = fixture(new Error());
  const document = f.engine.document;
  let replacementReadable = true;
  const deleted: string[] = [];
  f.engine.document = async id => ({ ...await document(id), readable: id !== "new" || replacementReadable });
  f.engine.upload = async () => f.engine.document("new");
  f.engine.deleteDocument = async id => {
    deleted.push(id);
    f.missing.add(id);
    replacementReadable = false;
  };
  await f.service.documentWrite(actor, "resource", "replace", { requestId: crypto.randomUUID(), documentId: "old", file: new File(["new"], "new.txt") });
  expect([f.status(), f.maintenance(), deleted]).toEqual(["deleting", true, ["old"]]);
  replacementReadable = true;
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), deleted]).toEqual(["complete", false, ["old"]]);
});

test("an unconfirmed old-document delete still requires a readable replacement", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  f.engine.upload = async () => f.engine.document("new");
  await expect(f.service.documentWrite(actor, "resource", "replace", {
    requestId, documentId: "old", file: new File(["bytes"], "new.txt"),
  })).rejects.toMatchObject({ code: "operation_unknown" });
  f.missing.add("new");
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  await expect(f.service.resolveOperation(actor, "resource", requestId, {
    revision: review.revision, decision: "verified", originalStamp: review.original!.stamp,
  })).rejects.toMatchObject({ code: "knowledge_replacement_cleanup_pending" });
  f.missing.add("old");
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["deleting", true, 1]);
  f.missing.delete("new");
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["complete", false, 1]);
});

test("manual replacement cleanup waits for the earlier native deletion without replaying it", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  f.engine.upload = async () => f.engine.document("new");
  await expect(f.service.documentWrite(actor, "resource", "replace", {
    requestId, documentId: "old", file: new File(["bytes"], "new.txt"),
  })).rejects.toMatchObject({ code: "operation_unknown" });
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: 2, decision: "abandon" }))
    .rejects.toMatchObject({ code: "knowledge_replacement_cleanup_pending" });
  expect(f.writes()).toBe(1);
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  const verify = () => f.service.resolveOperation(actor, "resource", requestId, {
    revision: review.revision, decision: "verified", originalStamp: review.original!.stamp,
  });
  await expect(verify()).rejects.toMatchObject({ status: 409, code: "knowledge_delete_confirmation_required" });
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["deleting", true, 1]);
  f.missing.add("old");
  await expect(verify()).resolves.toMatchObject({ status: "complete" });
  expect([f.maintenance(), f.writes()]).toEqual([false, 1]);
});

test("concurrent retries of a legacy rejected creation dispatch only once", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const input = { name: "Library", requestId: crypto.randomUUID(), templateId: "template" };
  await f.repo.updateOperation(input.requestId, { status: "rejected" });
  const retry = () => f.service.create(actor, input).catch(error => error.code);
  expect((await Promise.all([retry(), retry()])).sort()).toEqual(["operation_pending", "operation_unknown"]);
  expect(f.writes()).toBe(1);
});

test("abandonment probes a replacement after a lost cleanup receipt without deleting either file again", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  const document = f.engine.document;
  f.engine.upload = async () => document("new");
  f.engine.document = async id => ({ ...await document(id), readable: id === "old" });
  await f.service.documentWrite(actor, "resource", "replace", { requestId, documentId: "old", file: new File(["x"], "file") });
  f.engine.document = document;
  const deleted: string[] = [];
  f.engine.deleteDocument = async id => { deleted.push(id); throw new KnowledgeError(503, "timeout", "upstream_unavailable"); };
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: 2, decision: "abandon", upstreamId: "new" }))
    .rejects.toMatchObject({ code: "operation_unknown" });
  await f.service.reconcile();
  expect(f.status()).toBe("abandoning");
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: 2, decision: "verified" }))
    .rejects.toMatchObject({ code: "knowledge_replacement_cleanup_pending" });
  const verify = () => f.service.resolveOperation(actor, "resource", requestId, { revision: 2, decision: "abandon" });
  await expect(verify()).rejects.toMatchObject({ status: 409, code: "knowledge_delete_confirmation_required" });
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), deleted]).toEqual(["abandoning", true, ["new"]]);
  f.missing.add("new");
  await expect(verify()).resolves.toMatchObject({ status: "abandoned" });
  expect([f.maintenance(), deleted]).toEqual([false, ["new"]]);
});

test("delete recovery requires absence and cannot abandon an outstanding native delete", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  await expect(f.service.documentWrite(actor, "resource", "delete", { requestId, documentId: "old" })).rejects.toThrow();
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  const verify = (originalStamp?: string) => f.service.resolveOperation(actor, "resource", requestId, {
    revision: review.revision, decision: "verified", originalStamp,
  });
  const conflict = { code: "knowledge_delete_confirmation_required", status: 409 };
  await expect(verify()).rejects.toMatchObject(conflict);
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: review.revision, decision: "abandon" }))
    .rejects.toMatchObject(conflict);
  const document = f.engine.document;
  f.engine.document = async id => ({ ...await document(id), stamp: "updated-after-review" });
  await expect(verify(review.original!.stamp)).rejects.toMatchObject(conflict);
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["unknown", true, 1]);
  f.missing.add("old");
  await verify();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["resolved", false, 1]);
});

test("a definitively rejected first abandonment allows a new decision without automatic deletion", async () => {
  const f = fixture(new KnowledgeError(409, "conflict", "upstream_conflict"));
  const requestId = crypto.randomUUID();
  const document = f.engine.document;
  f.engine.upload = async () => document("new");
  f.engine.document = async id => ({ ...await document(id), readable: id === "old" });
  await f.service.documentWrite(actor, "resource", "replace", { requestId, documentId: "old", file: new File(["x"], "file") });
  f.engine.document = document;
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: 2, decision: "abandon" }))
    .rejects.toMatchObject({ code: "upstream_conflict" });
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), f.writes()]).toEqual(["unknown", true, 1]);
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  const deleted: string[] = [];
  f.engine.deleteDocument = async id => { deleted.push(id); };
  await f.service.resolveOperation(actor, "resource", requestId, {
    revision: review.revision, decision: "verified", originalStamp: review.original!.stamp,
  });
  expect(deleted).toEqual(["old"]);
});

test("first abandonment pauses automatic replacement even if the pre-delete original check fails", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  const document = f.engine.document;
  f.engine.upload = async () => document("new");
  f.engine.document = async id => ({ ...await document(id), readable: id === "old" });
  await f.service.documentWrite(actor, "resource", "replace", { requestId, documentId: "old", file: new File(["x"], "file") });
  let oldReads = 0;
  f.engine.document = async id => {
    if (id === "old" && ++oldReads === 2) throw new KnowledgeError(404, "missing", "upstream_missing");
    return document(id);
  };
  const deleted: string[] = [];
  f.engine.deleteDocument = async id => { deleted.push(id); f.missing.add(id); };
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: 2, decision: "abandon", upstreamId: "new" }))
    .rejects.toMatchObject({ status: 404, code: "upstream_missing" });
  f.engine.document = document;
  await f.service.reconcile();
  expect([f.status(), f.maintenance(), deleted]).toEqual(["unknown", true, []]);
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: review.revision, decision: "abandon" }))
    .resolves.toMatchObject({ status: "abandoned" });
  expect([f.maintenance(), deleted]).toEqual([false, ["new"]]);
  await expect(f.service.documentWrite(actor, "resource", "replace", { requestId, documentId: "old", file: new File(["x"], "file") }))
    .rejects.toMatchObject({ status: 409, code: "knowledge_operation_finished" });
});

test("unconfirmed replace upload without a created document can be abandoned only when the original stays readable", async () => {
  const f = fixture(new KnowledgeError(503, "timeout", "upstream_unavailable"));
  const requestId = crypto.randomUUID();
  const document = f.engine.document;
  let originalReadable = false;
  f.engine.document = async id => ({ ...await document(id), readable: id !== "old" || originalReadable });
  await expect(f.service.documentWrite(actor, "resource", "replace", {
    requestId, documentId: "old", file: new File(["bytes"], "new.txt"),
  })).rejects.toMatchObject({ code: "operation_unknown" });
  expect([f.status(), f.maintenance()]).toEqual(["unknown", true]);
  const review = await f.service.reviewOperation(actor, "resource", requestId);
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: review.revision, decision: "abandon" }))
    .rejects.toMatchObject({ status: 409, code: "knowledge_replacement_required" });
  expect([f.status(), f.maintenance()]).toEqual(["unknown", true]);
  originalReadable = true;
  await expect(f.service.resolveOperation(actor, "resource", requestId, { revision: review.revision, decision: "abandon" }))
    .resolves.toMatchObject({ status: "abandoned" });
  expect(f.maintenance()).toBe(false);
  await expect(f.service.documentWrite(actor, "resource", "replace", {
    requestId, documentId: "old", file: new File(["bytes"], "new.txt"),
  })).rejects.toMatchObject({ status: 409, code: "knowledge_operation_finished" });
});
