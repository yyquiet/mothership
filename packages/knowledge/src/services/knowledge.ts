import { createHash } from "node:crypto";
import { directoryRepository } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import { createSystemPublications, PublicationError, requirePublicationPermission, type ResourceScope } from "@mothership/publications";
import type { OrganizationIds, SystemResourceEntry, SystemPublication } from "@mothership/publications/contracts";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { KnowledgeBinding, KnowledgeDocument, KnowledgeEntry, KnowledgeOperationReview, KnowledgeServiceStatus, KnowledgeSource } from "../../contracts";
import type { KnowledgeOperationMarker } from "../../db/schema";
import { KnowledgeError, type KnowledgeDependencies, type KnowledgeEngine } from "../types";
import type { createKnowledgeRepository, KnowledgeOperation } from "../repositories/knowledge";
import { createKnowledgeReader } from "./reads";
import { createKnowledgeGroupPolicy } from "./group-policy";

type Entry = SystemResourceEntry<KnowledgeBinding, KnowledgeBinding, Date>;
type AdminEntry = Entry & Pick<KnowledgeEntry, "source" | "upstreamStatus" | "upstreamMessage" | "maintenance">;
type Published = SystemPublication<KnowledgeBinding, Date>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unknown = (status = 409) => new KnowledgeError(status, "Operation outcome is unknown; inspect the native service before continuing", "operation_unknown", { reason: "UNCONFIRMED" });
// A missing response after dispatch is not a rejection. Keep the first attempt's HTTP status.
const rejectedWrite = (error: unknown) => error instanceof KnowledgeError &&
  (error.code === "upstream_conflict" || error.code === "upstream_missing" || error.code === "knowledge_source_id_invalid" || error.code === "knowledge_delete_permission_denied");
const unknownWrite = (error: unknown) => unknown(error instanceof KnowledgeError ? error.status : 503);
const pending = () => new KnowledgeError(409, "Operation is still processing; refresh to check its actual state", "operation_pending");
const cleanupPending = () => new KnowledgeError(409, "Verify the outcome of the outstanding deletion before continuing", "knowledge_replacement_cleanup_pending");
const confirmDeletion = () => new KnowledgeError(409, "Confirm that the document has been deleted in WeKnora, then submit verification", "knowledge_delete_confirmation_required");
const legacyCleanupPending = () => new KnowledgeError(409, "Confirm that delete tasks for both documents have settled in WeKnora", "knowledge_legacy_replacement_unconfirmed");
const replacementUnreadable = () => new KnowledgeError(409, "Replacement document is not safely readable", "knowledge_replacement_unreadable");
const absent = (error: unknown) => error instanceof KnowledgeError && error.code === "upstream_missing";
// Older code could change the delete direction after it had recorded a new document ID.
const needsDeleteHistoryReview = (operation: KnowledgeOperation) => operation.kind === "replace" && operation.marker?.deleteTarget === undefined &&
  (!!operation.upstreamId || !["started", "unknown"].includes(operation.status));
const documentReceipt = (operation: KnowledgeOperation, document: KnowledgeDocument) =>
  operation.kind === "replace" && ["uploaded", "deleting", "abandoning"].includes(operation.status) ? { ...document, processing: true } : document;

/** Combines live engine metadata with platform access policy and durable, locator-only write recovery. */
export function createKnowledgeService(deps: KnowledgeDependencies, repo: ReturnType<typeof createKnowledgeRepository>, engine: KnowledgeEngine | null) {
  const configured = () => { if (!engine || !deps.config) throw new KnowledgeError(503, "Knowledge service is not configured", "knowledge_unconfigured"); return engine; };
  const binding = (entry: Entry): KnowledgeBinding => {
    const value = entry.versions.find(v => v.id === entry.currentVersionId)?.definition ?? entry.draft?.definition;
    if (!value) throw new KnowledgeError(409, "Knowledge association is incomplete", "knowledge_binding_incomplete"); return value;
  };
  const store = createSystemPublications<KnowledgeBinding>({ ...deps, kind: "knowledge", initiallyDisabled: true,
    prepareDraft(value) {
      if (!deps.config || value.instanceId !== deps.config.instanceId || !value.knowledgeBaseId) throw new KnowledgeError(422, "Invalid knowledge binding", "knowledge_binding_invalid");
      return { instanceId: value.instanceId, knowledgeBaseId: value.knowledgeBaseId };
    },
    async deleteResource({ connection, resourceId }) {
      await directoryRepository(connection).retire(resourceId);
    },
  });
  const get = async (actor: Actor, id: string, revision?: number) => {
    const entry = await store.get(actor, id);
    if (!entry) throw new KnowledgeError(404, "Knowledge association not found", "knowledge_binding_not_found");
    if (revision !== undefined && revision !== entry.revision) throw new PublicationError(409, "Resource revision changed; reload and retry", "PUBLICATION_STALE_REVISION"); return entry;
  };
  const source = async (id: string): Promise<KnowledgeSource> => {
    const native = configured(), value = await native.library(id);
    const [all, ready, failed] = await Promise.all([native.documents(id, { pageSize: 1 }), native.documents(id, { pageSize: 1, status: "ready" }), native.documents(id, { pageSize: 1, status: "failed" })]);
    const failures = failed.total;
    return { ...value, documents: { total: all.total, ready: ready.total, failed: failures, processing: Math.max(0, all.total - ready.total - failures) } };
  };
  const present = async (entry: Entry): Promise<AdminEntry> => {
    let native: KnowledgeSource | null = null, upstreamStatus: KnowledgeEntry["upstreamStatus"] = "ready", upstreamMessage: string | undefined;
    const locator = binding(entry), local = await repo.binding(entry.id);
    try {
      if (!deps.config || locator.instanceId !== deps.config.instanceId) throw new KnowledgeError(503, "Knowledge service is not configured", "knowledge_unconfigured");
      native = await source(locator.knowledgeBaseId);
    } catch (error) { upstreamStatus = absent(error) ? "missing" : "unavailable"; upstreamMessage = absent(error) ? "Native knowledge base no longer exists" : "Knowledge engine unavailable"; }
    const result = { ...entry, name: native?.name ?? entry.name, versions: entry.versions.map(v => ({ ...v, name: native?.name ?? v.name })), source: native, upstreamStatus, upstreamMessage, maintenance: !local || local.maintenance || await repo.hasMaintenance(entry.id) };
    return result;
  };
  const ensureDocument = async (libraryId: string, id: string) => {
    const document = await configured().document(id);
    if (document.libraryId !== libraryId) throw new KnowledgeError(404, "Document not found", "knowledge_document_not_found"); return document;
  };
  const association = async (actor: Actor, id: string) => {
    const entry = await get(actor, id), value = binding(entry);
    const row = await repo.binding(id);
    if (!row || row.instanceId !== value.instanceId || row.knowledgeBaseId !== value.knowledgeBaseId) throw new KnowledgeError(409, "Knowledge association is incomplete", "knowledge_binding_incomplete");
    return { entry, value, row };
  };
  const local = async (actor: Actor, id: string) => {
    const state = await association(actor, id);
    if (!deps.config || state.value.instanceId !== deps.config.instanceId) throw new KnowledgeError(503, "Knowledge service unavailable", "upstream_unavailable");
    return state;
  };
  const keyFor = (value: KnowledgeBinding) => `binding:${value.instanceId}:${value.knowledgeBaseId}`;
  /** One native binding lock covers remote edits, maintenance, recovery and physical unlink. */
  const withBinding = async <T>(actor: Actor, id: string, run: (state: Awaited<ReturnType<typeof local>>) => Promise<T>, requireConfigured = true): Promise<T> => {
    const read = requireConfigured ? local : association, observed = await read(actor, id);
    return repo.lock(keyFor(observed.value), async () => {
      const current = await read(actor, id);
      if (current.row.id !== observed.row.id) throw new KnowledgeError(409, "Knowledge association changed", "knowledge_binding_changed");
      return run(current);
    });
  };
  const clearMaintenance = async (id: string) => { if (!await repo.hasMaintenance(id)) await repo.maintenance(id, false); };
  const assemble = (actor: Actor, nativeId: string, operationId: string, initialFields?: { name: string; description?: string }) => repo.lock(`binding:${deps.config!.instanceId}:${nativeId}`, async () => {
    const operation = await repo.operation(operationId);
    // The request may have finished and been unlinked while this retry waited for the binding.
    if (initialFields && operation?.status === "complete" && operation.resourceId) return get(actor, operation.resourceId);
    const row = await repo.reserve(deps.config!.instanceId, nativeId);
    if (row.resourceId) {
      if (operation?.resourceId === row.resourceId) { const existing = await store.get(actor, row.resourceId); if (existing) return existing; }
      throw new KnowledgeError(409, "Knowledge base is already associated", "already_associated");
    }
    // Apply creation fields before exposing the binding. Retries of an attached library
    // return the same resource without overwriting edits made through the normal editor.
    if (initialFields) await configured().patchLibrary(nativeId, initialFields);
    const key = `knowledge_${row.id}`;
    let entry = (await store.list(actor)).find(item => item.key === key);
    if (!entry) entry = await store.create(actor, { key, name: key, definition: { instanceId: row.instanceId, knowledgeBaseId: nativeId } });
    await repo.updateOperation(operationId, { resourceId: entry.id, upstreamId: nativeId, status: "linking" });
    if (entry.enabled) entry = await store.setEnabled(actor, entry.id, false, entry.revision);
    if (!entry.currentVersionId) { await store.publishDraft(actor, entry.id, entry.revision); entry = (await store.get(actor, entry.id))!; }
    await repo.attach(row.id, entry.id); return entry;
  });
  const requireWrite = (actor: Actor, kind: string) => {
    requirePublicationPermission(actor, "knowledge.write");
    if (kind === "associate" || kind === "create") {
      requirePublicationPermission(actor, "knowledge.read");
      requirePublicationPermission(actor, "knowledge.publish");
    }
  };
  const start = async (actor: Actor, requestId: string, kind: string, input: unknown,
    options: { resourceId?: string; targetId?: string; preflight?: () => Promise<void> } = {}) => {
    const { resourceId, targetId, preflight } = options;
    // A read-only preflight must not consume the form's key. Existing receipts take precedence.
    if (preflight && !await repo.operation(requestId)) await preflight();
    const claim = await repo.claim({ id: requestId, actorId: actor.userId, kind, fingerprint: hash(input), resourceId, targetId });
    // Older versions persisted rejected preflights. Only the same actor and payload can reclaim one.
    if (kind === "create" && preflight && !claim.fresh && claim.operation.status === "rejected" && !claim.operation.upstreamId) {
      await preflight();
      const operation = await repo.retryRejectedCreate(requestId);
      if (!operation) throw pending();
      return { operation, fresh: true };
    }
    return claim;
  };
  const complete = async (operation: KnowledgeOperation, patch: { upstreamId?: string; resourceId?: string } = {}) => {
    await repo.updateOperation(operation.id, { ...patch, status: "complete" });
    if (operation.resourceId) await clearMaintenance(operation.resourceId);
  };
  const matchesMarker = (operation: KnowledgeOperation, row: Awaited<ReturnType<typeof repo.binding>>) => !!row && !!operation.marker &&
    operation.marker.bindingId === row.id && operation.marker.instanceId === row.instanceId && operation.marker.knowledgeBaseId === row.knowledgeBaseId && row.instanceId === deps.config?.instanceId;
  const finish = async (operation: KnowledgeOperation, status: "complete" | "failed" | "resolved" | "abandoned" | "rejected") => {
    if (operation.resourceId) await repo.finish(operation.id, operation.resourceId, status);
  };
  const probeDocument = async (libraryId: string, documentId: string) => {
    try { return await ensureDocument(libraryId, documentId); }
    catch (error) {
      // WeKnora's single-document route also returns 404 on some lookup failures.
      if (!absent(error)) throw error;
      const confirmed = await configured().findDocumentInLibrary(libraryId, documentId);
      // Batch metadata confirms presence, while normal reads still require the single-document route.
      return confirmed && { ...confirmed, readable: false };
    }
  };
  // Persist intent before dispatch. A crash or missing receipt leaves a probe-only operation.
  const dispatchDelete = async (operation: KnowledgeOperation, marker: KnowledgeOperationMarker, target: string, deleteTarget: "original" | "replacement") => {
    if (marker.deleteTarget !== null) throw cleanupPending();
    await repo.updateOperation(operation.id, { status: deleteTarget === "original" ? "deleting" : "abandoning", marker: { ...marker, deleteTarget } });
    try { await configured().deleteDocument(target); }
    catch (error) {
      if (rejectedWrite(error)) {
        if (operation.kind === "delete") await finish(operation, "rejected");
        else {
          // After a rejected abandonment wait for a new decision before touching the original.
          await repo.updateOperation(operation.id, { status: deleteTarget === "original" ? "uploaded" : "unknown", marker });
          if (deleteTarget === "original") return false;
        }
        throw error;
      }
      if (operation.kind === "delete") await repo.updateOperation(operation.id, { status: "unknown" });
      throw unknownWrite(error);
    }
    return true;
  };
  /** Only native identities and observed generations prove a task's progress; uncertain creates are never replayed. */
  const reconcileOperation = async (operation: KnowledgeOperation, alreadyLocked = false): Promise<void> => {
    if (!operation.resourceId || !engine) return;
    const observed = await repo.binding(operation.resourceId); if (!observed || observed.instanceId !== deps.config?.instanceId) return;
    const run = async () => {
      let current = await repo.operation(operation.id);
      if (!current || !["started", "unknown", "uploaded", "waiting", "deleting", "abandoning"].includes(current.status) || !current.resourceId) return;
      const row = await repo.binding(current.resourceId); if (!row || row.id !== observed.id) return;
      if (!matchesMarker(current, row)) {
        // This implementation persists the marker before maintenance or any external write.
        if (!current.marker && !row.maintenance && current.status === "started") await repo.updateOperation(current.id, { status: "rejected" });
        return;
      }
      const marker = current.marker!;
      if (needsDeleteHistoryReview(current)) return;
      if (current.status === "started" && current.kind === "delete" && marker.deleteTarget == null) {
        // Both versions persist the delete status before calling WeKnora.
        await finish(current, "rejected");
        return;
      }
      const probe = (id: string) => probeDocument(row.knowledgeBaseId, id);
      if (current.status === "started") { await repo.updateOperation(current.id, { status: "unknown" }); current = { ...current, status: "unknown" }; }
      if (marker.deleteTarget === "replacement") {
        if (current.kind !== "replace" || !current.upstreamId || !current.targetId || current.upstreamId === current.targetId) return;
        if (!await probe(current.upstreamId) && (await ensureDocument(row.knowledgeBaseId, current.targetId)).readable) await finish(current, "abandoned");
        return;
      }
      if (current.status === "unknown" && ["retry", "text-update"].includes(current.kind)) {
        if (!current.targetId || !current.marker?.beforeStamp) return;
        const document = await probe(current.targetId);
        if (!document || !["ready", "failed"].includes(document.view.status)) return;
        const stamp = current.kind === "text-update" ? (await engine.text(current.targetId)).stamp : document.stamp;
        if (stamp !== current.marker.beforeStamp) await finish(current, "resolved");
        return;
      }
      if (current.kind === "replace") {
        if (!current.upstreamId || !current.targetId || current.upstreamId === current.targetId) return;
        const replacement = await probe(current.upstreamId);
        if (!replacement || replacement.view.status === "failed") {
          const original = await probe(current.targetId);
          if (original?.readable && marker.deleteTarget === null && current.status !== "deleting") await finish(current, "failed");
          return;
        }
        if (!replacement.readable) return;
        const original = await probe(current.targetId);
        if (original) {
          // Only a verified upload with no outstanding DELETE can start cleanup.
          if (current.status !== "uploaded" || marker.deleteTarget !== null) return;
          if (original.view.status === "deleting") {
            await repo.updateOperation(current.id, { status: "deleting", marker: { ...marker, deleteTarget: "original" } });
            return;
          }
          if (marker.beforeStamp !== undefined && original.stamp !== marker.beforeStamp) return;
          if (!(await ensureDocument(row.knowledgeBaseId, current.upstreamId)).readable) return;
          if (!await dispatchDelete(current, marker, current.targetId, "original") || await probe(current.targetId)) return;
        }
        if ((await ensureDocument(row.knowledgeBaseId, current.upstreamId)).readable) await finish(current, "complete");
        return;
      }
      const target = current.targetId ?? current.upstreamId;
      const document = target ? await probe(target) : null;
      if (current.kind === "delete") {
        if (target && !document) await finish(current, "complete");
        return;
      }
      if (document && ["ready", "failed"].includes(document.view.status)) await finish(current, document.view.status === "failed" ? "failed" : "complete");
    };
    return alreadyLocked ? run() : repo.lock(keyFor({ instanceId: observed.instanceId, knowledgeBaseId: observed.knowledgeBaseId }), run);
  };
  const reconcile = async () => { if (!engine) return; for (const operation of await repo.pending()) await reconcileOperation(operation).catch(() => undefined); };
  const presentOperation = (operation: KnowledgeOperation) => ({ id: operation.id, kind: operation.kind, targetId: operation.targetId ?? undefined,
    upstreamId: operation.upstreamId ?? undefined, status: operation.status, updatedAt: operation.updatedAt.toISOString() });
  const operationFor = async (id: string, operationId: string) => {
    const operation = await repo.operation(operationId);
    if (!operation || operation.resourceId !== id) throw new KnowledgeError(404, "Operation not found", "knowledge_operation_not_found");
    return operation;
  };
  const reviewOperation = async (actor: Actor, id: string, operationId: string): Promise<KnowledgeOperationReview> => {
    requirePublicationPermission(actor, "knowledge.write");
    const state = await local(actor, id);
    const operation = await operationFor(id, operationId);
    const review = { operation: presentOperation(operation), revision: state.entry.revision };
    if (!["replace", "delete"].includes(operation.kind) || !operation.targetId || !matchesMarker(operation, state.row)) return review;
    const original = await probeDocument(state.value.knowledgeBaseId, operation.targetId);
    return { ...review, ...(needsDeleteHistoryReview(operation) ? { deleteHistoryUnconfirmed: true } : {}),
      original: original ? { title: original.view.title, updatedAt: original.view.updatedAt, stamp: hash(original.stamp) } : null };
  };
  /** Manual recovery checks the current association, exact task generation and native terminal state before changing access. */
  const resolveOperation = (actor: Actor, id: string, operationId: string, input: {
    revision: number; decision: "verified" | "abandon"; upstreamId?: string; originalStamp?: string; deleteTasksSettled?: true;
  }) => withBinding(actor, id, async state => {
    requirePublicationPermission(actor, "knowledge.write");
    await get(actor, id, input.revision);
    const operation = await operationFor(id, operationId);
    if (!["started", "unknown", "uploaded", "waiting", "deleting", "abandoning"].includes(operation.status)) throw new KnowledgeError(409, "Operation is already terminal; refresh its current generation", "knowledge_operation_finished");
    if (!matchesMarker(operation, state.row) || operation.marker!.resourceRevision > state.entry.revision) throw new KnowledgeError(409, "Operation association or generation changed", "operation_identity_changed", { reason: "ASSOCIATION" });
    const marker = operation.marker!;
    const libraryId = state.value.knowledgeBaseId;
    const probe = (nativeId: string) => probeDocument(libraryId, nativeId);
    const isCreate = ["file", "text", "url", "replace"].includes(operation.kind);
    const nativeId = operation.upstreamId ?? input.upstreamId;
    if (operation.upstreamId && input.upstreamId && input.upstreamId !== operation.upstreamId) throw new KnowledgeError(409, "Operation target changed", "operation_identity_changed", { reason: "TARGET" });
    if (needsDeleteHistoryReview(operation)) {
      if (!input.deleteTasksSettled) throw legacyCleanupPending();
      if (!operation.targetId || !operation.upstreamId || operation.targetId === operation.upstreamId)
        throw new KnowledgeError(409, "Operation target is missing or invalid", "operation_identity_changed", { reason: "TARGET" });
      const keepOriginal = input.decision === "abandon";
      const survivor = keepOriginal ? operation.targetId : operation.upstreamId;
      const removed = keepOriginal ? operation.upstreamId : operation.targetId;
      if (await probe(removed)) throw confirmDeletion();
      if (!(await ensureDocument(libraryId, survivor)).readable) throw legacyCleanupPending();
      await store.recordExternalChange(actor, id, input.revision);
      await finish(operation, keepOriginal ? "abandoned" : "complete");
      return presentOperation((await repo.operation(operation.id))!);
    }
    if (operation.kind === "delete") {
      if (!operation.targetId) throw new KnowledgeError(409, "Operation target is missing", "operation_identity_changed", { reason: "TARGET" });
      if (input.decision !== "verified") throw confirmDeletion();
    }
    const abandoning = operation.status === "abandoning" || marker.deleteTarget === "replacement";
    const deletingOriginal = operation.kind === "replace" && (operation.status === "deleting" || marker.deleteTarget === "original");
    if (deletingOriginal && input.decision === "abandon" || abandoning && input.decision === "verified")
      throw cleanupPending();
    const terminal = (document: Awaited<ReturnType<typeof probe>>) => {
      if (document && !["ready", "failed"].includes(document.view.status)) throw new KnowledgeError(409, "Native document is still processing; inspect it before resolving", "operation_processing");
    };
    if (input.decision === "abandon" && ["file", "text", "url"].includes(operation.kind)) {
      // New imports cannot invalidate an old document. Stop platform tracking while retaining every possible native result.
      if (nativeId) await probe(nativeId);
      const reserved = await store.recordExternalChange(actor, id, input.revision);
      await repo.updateOperation(operation.id, { marker: { ...operation.marker!, resourceRevision: reserved.revision } });
      await finish(operation, "abandoned");
      return presentOperation((await repo.operation(operation.id))!);
    }
    if (input.decision === "abandon" && operation.kind === "replace" && !nativeId && !deletingOriginal && !abandoning &&
      (marker.deleteTarget === null || marker.deleteTarget === undefined)) {
      const original = operation.targetId ? await probe(operation.targetId) : null;
      terminal(original);
      if (!original?.readable) throw new KnowledgeError(409, "Original document is not safely readable; the replacement cannot be abandoned", "knowledge_replacement_required");
      const reserved = await store.recordExternalChange(actor, id, input.revision);
      await repo.updateOperation(operation.id, {
        marker: { ...marker, resourceRevision: reserved.revision, ...(marker.deleteTarget === undefined ? { deleteTarget: null } : {}) },
      });
      await finish(operation, "abandoned");
      return presentOperation((await repo.operation(operation.id))!);
    }
    const created = isCreate && nativeId ? await probe(nativeId) : null;
    if (isCreate) {
      if (!nativeId || nativeId === operation.targetId) throw new KnowledgeError(409, "Identify the actual created document; uncertain writes cannot be replayed", "operation_unknown", { reason: "IDENTIFY_CREATED" });
      if (!operation.upstreamId && (!created || created.ingestOperationId !== operation.id)) throw new KnowledgeError(409, "Created document does not prove this operation's identity", "operation_identity_changed", { reason: "CREATION_PROOF" });
      if (created && abandoning) throw confirmDeletion();
      terminal(created);
    }
    // The first DELETE may still take effect. Only a readable replacement can satisfy recovery.
    if (deletingOriginal && !created?.readable) throw cleanupPending();
    const original = operation.targetId ? await probe(operation.targetId) : null;
    // WeKnora binds queued DELETE to the library and document ID. The worker has
    // no expected version, so recovery after dispatch only confirms absence.
    if (original && (operation.kind === "delete" || deletingOriginal)) throw confirmDeletion();
    terminal(original);
    if (input.decision === "abandon" && operation.kind === "replace" && !original?.readable) throw new KnowledgeError(409, "Original document is not safely readable; the replacement cannot be abandoned", "knowledge_replacement_required");
    if (operation.kind === "replace" && (!created || created.view.status === "failed") && !original?.readable) throw new KnowledgeError(409, "Original document is not safely readable; keep the maintenance barrier", "knowledge_original_unreadable");
    if (operation.kind === "replace" && input.decision === "verified" && created?.view.status === "ready" && !created.readable)
      throw replacementUnreadable();
    if (["retry", "text-update"].includes(operation.kind) && !original) throw new KnowledgeError(409, "Original document no longer exists; recovery cannot verify its generation", "knowledge_original_missing");
    if (input.decision === "verified" && ["retry", "text-update"].includes(operation.kind)) {
      const stamp = operation.kind === "text-update" ? (await configured().text(operation.targetId!)).stamp : original!.stamp;
      if (!operation.marker?.beforeStamp || stamp === operation.marker.beforeStamp) throw new KnowledgeError(409, "Native source is unchanged; abandon the unexecuted operation instead", "knowledge_source_unchanged");
    }
    const verifiedReplacement = input.decision === "verified" && operation.kind === "replace" && created?.readable;
    if (verifiedReplacement && original && input.originalStamp !== hash(original.stamp))
      throw new KnowledgeError(409, "Native source changed; compare the current fields before saving", "source_conflict");
    const reserved = await store.recordExternalChange(actor, id, input.revision);
    const updatedMarker = { ...marker, resourceRevision: reserved.revision,
      // With no saved replacement ID, the legacy code could not have dispatched either delete.
      ...(operation.kind === "replace" && marker.deleteTarget === undefined ? { deleteTarget: null } : {}),
      ...(verifiedReplacement && original ? { beforeStamp: original.stamp } : {}) };
    const abandoningReadyReplacement = !abandoning && input.decision === "abandon" && isCreate && created?.view.status === "ready";
    await repo.updateOperation(operation.id, {
      ...(nativeId && isCreate ? { upstreamId: nativeId } : {}),
      // Pause automatic replacement completion before re-checking the original document.
      ...(abandoningReadyReplacement ? { status: "unknown" } : {}),
      marker: updatedMarker,
    });
    if (abandoning) {
      await reconcileOperation(operation, true);
    } else if (abandoningReadyReplacement) {
      await repo.maintenance(id, true);
      if (!(await ensureDocument(libraryId, operation.targetId!)).readable)
        throw new KnowledgeError(409, "Original document is not safely readable; the replacement cannot be abandoned", "knowledge_replacement_required");
      await dispatchDelete(operation, updatedMarker, nativeId!, "replacement");
      await reconcileOperation(operation, true);
    } else if (verifiedReplacement) {
      await repo.maintenance(id, true);
      if (!deletingOriginal) await repo.updateOperation(operation.id, { status: "uploaded" });
      await reconcileOperation(operation, true);
    } else await finish(operation, input.decision === "verified" ? "resolved" : "abandoned");
    return presentOperation((await repo.operation(operation.id))!);
  });
  const policy = async (item: Published | null, connection?: PostgresJsDatabase) => {
    if (!item || !engine || !deps.config || item.version.definition.instanceId !== deps.config.instanceId) return null;
    const row = await repo.binding(item.resource.id, connection); if (!row || row.maintenance || row.knowledgeBaseId !== item.version.definition.knowledgeBaseId || await repo.hasMaintenance(item.resource.id, connection)) return null;
    return item;
  };
  const usable = async (item: Published | null, connection?: PostgresJsDatabase) => {
    item = await policy(item, connection); if (!item || connection) return item;
    const row = (await repo.binding(item.resource.id))!;
    try { const native = await configured().library(row.knowledgeBaseId); if (!native.supported) return null; return { ...item, resource: { ...item.resource, name: native.name }, version: { ...item.version, name: native.name } }; } catch { return null; }
  };
  const reader = engine ? createKnowledgeReader(engine) : null;
  return {
    store, reconcile, reviewOperation, resolveOperation,
    groupPolicy: createKnowledgeGroupPolicy(deps, store.get),
    async operations(actor: Actor, id: string) { await get(actor, id); return { items: (await repo.forResource(id)).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 100).map(presentOperation) }; },
    async status(): Promise<KnowledgeServiceStatus> {
      if (!engine) return { configured: false, state: "unconfigured", version: "v0.9.1", sso: "disabled", message: "Knowledge service is not configured" };
      try { await engine.catalog(); const sso = await engine.sso().catch(() => false); return { configured: true, state: "ready", version: "v0.9.1", sso: deps.nativeLaunch && sso ? "enabled" : "disabled" }; }
      catch { return { configured: true, state: "unavailable", version: "v0.9.1", sso: "unavailable", message: "Knowledge engine unavailable" }; }
    },
    async list(actor: Actor, connection?: PostgresJsDatabase) {
      const entries = await store.list(actor, connection);
      if (connection) { const bindings = await repo.bindings(connection); return entries.filter(entry => bindings.some(row => row.resourceId === entry.id && row.instanceId === deps.config?.instanceId)); }
      return Promise.all(entries.map(present));
    },
    async entry(actor: Actor, id: string) { return present(await get(actor, id)); },
    /** Administrative impact uses persisted policy even while content is unavailable or under maintenance. */
    async grantScope(actor: Actor, versionId: string, connection?: PostgresJsDatabase) {
      const entry = (await store.list(actor, connection)).find(entry => entry.versions.some(version => version.id === versionId));
      return entry && { organizationIds: entry.organizationIds, userIds: entry.userIds };
    },
    async catalog(actor: Actor) {
      requirePublicationPermission(actor, "knowledge.read"); const rows = await configured().catalog(), links = await repo.bindings();
      return rows.map(row => ({ ...row, linkedResourceId: links.find(link => link.instanceId === deps.config?.instanceId && link.knowledgeBaseId === row.id)?.resourceId ?? undefined }));
    },
    async associate(actor: Actor, input: { knowledgeBaseId: string; requestId: string }) {
      requireWrite(actor, "associate");
      const { operation, fresh } = await start(actor, input.requestId, "associate", input);
      if (!fresh && operation.resourceId && operation.status === "complete") return present(await get(actor, operation.resourceId));
      try {
        const native = await configured().library(input.knowledgeBaseId); if (!native.supported) throw new KnowledgeError(422, "Only document knowledge bases are supported", "knowledge_type_unsupported");
        const entry = await assemble(actor, native.id, operation.id); await complete(operation, { resourceId: entry.id, upstreamId: native.id }); return present(entry);
      } catch (error) { await repo.updateOperation(operation.id, { status: "failed" }); throw error; }
    },
    async create(actor: Actor, input: { name: string; description?: string; templateId?: string; requestId: string }) {
      requireWrite(actor, "create");
      // Hold the attempt lock through the first native write and durable receipt. A restarted
      // process can classify an orphaned claim once it owns the same lock, without redispatching.
      const operation = await repo.lock(`create:${input.requestId}`, async () => {
        const { operation, fresh } = await start(actor, input.requestId, "create", input, { preflight: async () => {
          const native = configured();
          if (input.templateId && !(await native.library(input.templateId)).supported)
            throw new KnowledgeError(422, "Only document knowledge bases are supported", "knowledge_type_unsupported");
        } });
        if (operation.upstreamId) return { ...operation, upstreamId: operation.upstreamId };
        if (!fresh) {
          if (operation.status === "rejected") throw new KnowledgeError(409, "Operation already finished", "knowledge_operation_finished");
          if (operation.status === "started") await repo.updateOperation(operation.id, { status: "unknown" });
          throw unknown();
        }
        const native = configured();
        let upstreamId: string | undefined;
        try {
          upstreamId = input.templateId ? await native.duplicate(input.templateId)
            : await native.createLibrary({ name: input.name, ...(input.description === undefined ? {} : { description: input.description }) });
          await repo.updateOperation(operation.id, { upstreamId, status: "created" });
          return { ...operation, upstreamId };
        } catch (error) {
          if (upstreamId) await repo.updateOperation(operation.id, { status: "created", upstreamId });
          else await repo.updateOperation(operation.id, { status: rejectedWrite(error) ? "rejected" : "unknown" });
          throw upstreamId || !rejectedWrite(error) ? unknownWrite(error) : error;
        }
      }).catch(error => {
        if (error instanceof KnowledgeError && error.code === "operation_busy") throw pending();
        throw error;
      });
      if (operation.status === "complete" && operation.resourceId) return present(await get(actor, operation.resourceId));
      const nativeId = operation.upstreamId;
      try {
        const entry = await assemble(actor, nativeId, operation.id, { name: input.name, description: input.description });
        await complete(operation, { resourceId: entry.id, upstreamId: nativeId }); return present(entry);
      } catch (error) {
        if (error instanceof KnowledgeError) {
          if (error.code === "operation_busy") throw pending();
          if (error.code === "knowledge_binding_not_found") throw error;
        }
        throw error instanceof PublicationError ? unknown(error.status) : unknownWrite(error);
      }
    },
    async patch(actor: Actor, id: string, input: { revision: number; baseline: { name: string; description: string }; name?: string; description?: string }) {
      requirePublicationPermission(actor, "knowledge.write");
      return withBinding(actor, id, async state => {
        await get(actor, id, input.revision);
        if (state.row.maintenance || await repo.hasUnfinished(id)) throw new KnowledgeError(409, "Knowledge base is under maintenance", "maintenance", { reason: "LIBRARY" });
        const current = await configured().library(state.value.knowledgeBaseId);
        if ((input.name !== undefined && current.name !== input.baseline.name) || (input.description !== undefined && current.description !== input.baseline.description)) throw new KnowledgeError(409, "Native source changed; compare the current fields before saving", "source_conflict");
        const { revision: _, baseline: __, ...patch } = input;
        await store.recordExternalChange(actor, id, input.revision);
        await configured().patchLibrary(state.value.knowledgeBaseId, patch);
        return present(await get(actor, id));
      });
    },
    async setOrganizations(actor: Actor, id: string, ids: string[] | null, revision: number, userIds?: string[]) {
      requirePublicationPermission(actor, "knowledge.grant");
      const entry = await get(actor, id, revision);
      const existingUsers = new Set(entry.userIds);
      const addsAccess = (entry.organizationIds !== null && (ids === null || ids.some(value => !entry.organizationIds!.includes(value)))) ||
        userIds?.some(value => !existingUsers.has(value));
      if (addsAccess) { const state = await local(actor, id); if (state.row.maintenance) throw new KnowledgeError(409, "Knowledge base is under maintenance", "maintenance", { reason: "LIBRARY" }); if (!(await configured().library(state.value.knowledgeBaseId)).supported) throw new KnowledgeError(422, "Unsupported knowledge-base type", "knowledge_type_unsupported"); }
      return present(await store.setOrganizations(actor, id, ids, revision, userIds));
    },
    async setEnabled(actor: Actor, id: string, enabled: boolean, revision: number) {
      requirePublicationPermission(actor, "knowledge.enable");
      if (enabled) { const state = await local(actor, id); if (state.row.maintenance) throw new KnowledgeError(409, "Knowledge base is under maintenance", "maintenance", { reason: "LIBRARY" }); if (!(await configured().library(state.value.knowledgeBaseId)).supported) throw new KnowledgeError(422, "Unsupported knowledge-base type", "knowledge_type_unsupported"); }
      return present(await store.setEnabled(actor, id, enabled, revision));
    },
    async remove(actor: Actor, id: string, revision: number) {
      requirePublicationPermission(actor, "knowledge.write");
      return withBinding(actor, id, async state => {
        if (state.row.maintenance || await repo.hasUnfinished(id)) throw new KnowledgeError(409, "Knowledge base has unfinished operations; revoke access or resolve them before unlinking", "operation_unfinished");
        const result = await store.remove(actor, id, revision); await repo.remove(id); return result;
      }, false);
    },
    async native(actor: Actor, id?: string) {
      requirePublicationPermission(actor, "knowledge.native"); configured(); const value = id ? binding(await get(actor, id)) : undefined;
      if (value) await configured().library(value.knowledgeBaseId);
      if (deps.nativeLaunch && await configured().sso().catch(() => false)) return deps.nativeLaunch(actor, value);
      const target = new URL("/platform/knowledge-bases" + (value ? "/" + encodeURIComponent(value.knowledgeBaseId) : ""), deps.config!.frontendURL);
      return { url: target.href };
    },
    async references(actor: Actor, id: string) { const entry = await get(actor, id); return await deps.dependencyReferences?.(actor, entry.versions.map(v => v.id)) ?? []; },
    async impact(actor: Actor, id: string, organizationIds: OrganizationIds, revision: number, userIds?: string[]) {
      const entry = await get(actor, id, revision);
      return await deps.dependencyImpact?.(actor, "knowledge", entry.versions.map(v => v.id), { organizationIds, ...(userIds && { userIds }) }) ?? [];
    },
    async history(actor: Actor, id: string) { await get(actor, id); return store.history(actor, id); },
    async documents(actor: Actor, id: string, options: { page?: number; pageSize?: number; query?: string; status?: string }) { const state = await local(actor, id); await reconcile(); return configured().documents(state.value.knowledgeBaseId, options); },
    async preview(actor: Actor, id: string, documentId: string, cursor?: string, referenceId?: string) {
      const state = await local(actor, id), document = await ensureDocument(state.value.knowledgeBaseId, documentId);
      if (!document.readable && !referenceId) return { document: document.view, content: "" };
      return reader!.read(state.value.knowledgeBaseId, documentId, cursor, async () => { await get(actor, id); }, referenceId);
    },
    async textDraft(actor: Actor, id: string, documentId: string) {
      const state = await local(actor, id), draft = await configured().text(documentId);
      if (draft.document.libraryId !== state.value.knowledgeBaseId) throw new KnowledgeError(404, "Document not found", "knowledge_document_not_found");
      return { document: draft.document.view, content: draft.content, stamp: draft.stamp };
    },
    async search(actor: Actor, id: string, query: string) { const state = await local(actor, id); if (state.row.maintenance) throw new KnowledgeError(409, "Knowledge base is under maintenance", "maintenance", { reason: "LIBRARY" }); return { results: await reader!.search(state.value.knowledgeBaseId, query, async () => { const current = await local(actor, id); if (current.row.maintenance) throw pending(); }) }; },
    /** Mutations preserve their actual native result and block replays when a response is ambiguous. */
    async documentWrite(actor: Actor, id: string, kind: "file" | "text" | "url" | "retry" | "text-update" | "replace" | "delete", input: { requestId: string; documentId?: string; file?: File; title?: string; content?: string; url?: string; stamp?: string }) {
      requireWrite(actor, kind);
      return withBinding(actor, id, async state => {
      const fileHash = input.file ? createHash("sha256").update(new Uint8Array(await input.file.arrayBuffer())).digest("hex") : undefined;
      const claim = await start(actor, input.requestId, kind, { ...input, file: undefined, fileHash, name: input.file?.name }, { resourceId: id, targetId: input.documentId });
      const operation = claim.operation;
      if (!claim.fresh) {
        if (["started", "unknown", "uploaded", "waiting", "deleting", "abandoning"].includes(operation.status)) await reconcileOperation(operation, true);
        const current = (await repo.operation(operation.id))!;
        if (current.status === "rejected") await repo.updateOperation(operation.id, { status: "started", marker: null });
        else {
          if (current.status === "unknown") throw unknown();
          if (current.status === "abandoned") throw new KnowledgeError(409, "Operation already finished", "knowledge_operation_finished");
          if (current.kind === "delete") {
            return { id: input.documentId!, processing: current.status !== "complete" && current.status !== "resolved" };
          }
          if (current.upstreamId) return documentReceipt(current, (await ensureDocument(state.value.knowledgeBaseId, current.upstreamId)).view);
          throw current.status === "started" ? pending() : unknown();
        }
      }
      const mutating = ["retry", "text-update", "replace", "delete"].includes(kind);
      if (state.row.maintenance && (await repo.binding(id))?.maintenance !== false) { await repo.updateOperation(operation.id, { status: "rejected" }); throw new KnowledgeError(409, "Knowledge base is under maintenance", "maintenance", { reason: "LIBRARY" }); }
      let beforeStamp: string | undefined;
      let marker: KnowledgeOperationMarker;
      try {
        if (input.documentId) beforeStamp = (await ensureDocument(state.value.knowledgeBaseId, input.documentId)).stamp;
        if (kind === "text-update") {
          const draft = await configured().text(input.documentId!);
          if (draft.document.libraryId !== state.value.knowledgeBaseId) throw new KnowledgeError(404, "Document not found", "knowledge_document_not_found");
          if (!input.stamp || input.stamp !== draft.stamp) throw new KnowledgeError(409, "Native text changed; compare the latest original source before saving", "stale_text");
          if (["processing", "deleting"].includes(draft.document.view.status)) throw new KnowledgeError(409, "Native text is still processing", "maintenance", { reason: "DOCUMENT_PROCESSING" });
          beforeStamp = draft.stamp;
        }
        const reserved = await store.recordExternalChange(actor, id, state.entry.revision);
        marker = { bindingId: state.row.id, instanceId: state.value.instanceId, knowledgeBaseId: state.value.knowledgeBaseId, resourceRevision: reserved.revision, beforeStamp,
          ...(kind === "replace" || kind === "delete" ? { deleteTarget: null } : {}) };
        await repo.updateOperation(operation.id, { marker });
      }
      catch (error) { await repo.updateOperation(operation.id, { status: "rejected" }); throw error; }
      if (mutating) await repo.maintenance(id, true);
      try {
        const native = configured();
        if (kind === "delete") {
          await dispatchDelete(operation, marker, input.documentId!, "original");
          await reconcileOperation(operation, true);
          return { id: input.documentId!, processing: (await repo.operation(operation.id))?.status !== "complete" };
        }
        const document = kind === "file" ? await native.upload(state.value.knowledgeBaseId, input.file!, undefined, operation.id) : kind === "replace" ? await native.upload(state.value.knowledgeBaseId, input.file!, input.file!.name, operation.id) : kind === "text" ? await native.createText(state.value.knowledgeBaseId, input.title!, input.content!, operation.id) : kind === "url" ? await native.createURL(state.value.knowledgeBaseId, input.url!, operation.id) : kind === "retry" ? await native.retry(input.documentId!) : await native.updateText(input.documentId!, input.title!, input.content!);
        if (document.libraryId !== state.value.knowledgeBaseId) throw new KnowledgeError(502, "Knowledge engine returned a document from another library", "invalid_upstream_response");
        if (kind === "replace" && document.view.id === input.documentId)
          throw new KnowledgeError(502, "Knowledge engine did not return a distinct replacement document", "invalid_upstream_response");
        await repo.updateOperation(operation.id, { upstreamId: document.view.id, status: kind === "replace" ? "uploaded" : "waiting" });
        await reconcileOperation(operation, true);
        if (mutating) await clearMaintenance(id);
        return kind === "replace" ? documentReceipt((await repo.operation(operation.id))!, document.view) : document.view;
      } catch (error) {
        const current = await repo.operation(operation.id);
        if (current?.status === "started") {
          if (rejectedWrite(error)) await finish(operation, "rejected");
          else {
            await repo.updateOperation(operation.id, { status: "unknown" });
            throw unknownWrite(error);
          }
        }
        if (current?.status === "deleting" && !rejectedWrite(error)) throw unknownWrite(error);
        throw error;
      }
      });
    },
    currentVersion: async (id: string, connection?: PostgresJsDatabase) => usable(await store.currentVersion(id, connection), connection),
    publishedVersion: async (id: string, connection?: PostgresJsDatabase) => usable(await store.publishedVersion(id, connection), connection),
    publishedForResource: async (id: string, connection?: PostgresJsDatabase) => (await Promise.all((await store.publishedForResource(id, connection)).map(item => usable(item, connection)))).filter((value): value is Published => value !== null),
    policyVisible: async (scope: ResourceScope, id: string) => policy(await store.visible(scope, id)),
    visible: async (scope: ResourceScope, id: string) => usable(await store.visible(scope, id)),
    current: async (scope: ResourceScope) => (await Promise.all((await store.current(scope)).map(item => usable(item)))).filter((value): value is Published => value !== null),
    publishedTo: async (scope: ResourceScope) => (await Promise.all((await store.publishedTo(scope)).map(item => usable(item)))).filter((value): value is Published => value !== null),
    reader,
  };
}
