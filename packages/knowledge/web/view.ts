import { MessageError, errorMessage, translate, type PublicFailure } from "@mothership/ui/i18n";
import { ApiError, newRequestId } from "@mothership/api/client";
import type { ApiSuccess } from "@mothership/api/contracts";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeEntry, KnowledgeOperation, KnowledgeOperationReview, KnowledgeSource, KnowledgeTextDraft } from "../contracts";

export const knowledgePath = "/api/knowledge";
export type BasicValues = { name: string; description: string };
export type BatchItem<T> = { id: string; label: string; value: T; requestId: string;
  /** requestId is the idempotency key. traceId belongs to the actual HTTP submission. */
  traceId?: string; diagnostic?: PublicFailure;
  state: "queued" | "pending" | "waiting" | "succeeded" | "failed"; error?: string };

/** Only show stages that add information beyond the localized status tag. */
export function documentStage(stage: KnowledgeDocument["stage"]) {
  if (stage === "pending") return translate("knowledge.pending");
  if (stage === "finalizing") return translate("errors.knowledgeFinalizing");
  if (stage === "cancelled") return translate("errors.knowledgeCancelled");
}

export function documentFailure(document: KnowledgeDocument): PublicFailure | undefined {
  if (document.status !== "failed" && !document.errorCode && !document.error) return;
  const legacyCode = document.status !== "failed" ? undefined : document.stage === "cancelled"
    ? "KNOWLEDGE_DOCUMENT_PROCESSING_CANCELLED" : "KNOWLEDGE_DOCUMENT_PROCESSING_FAILED";
  return { code: document.errorCode ?? legacyCode, message: document.error };
}

/** The polling read verifies the submitted operation. Its own trace never identifies the write. */
export function settleDocument(item: BatchItem<KnowledgeDocument>, action: "retry" | "delete", document?: KnowledgeDocument): BatchItem<KnowledgeDocument> {
  const succeeded = action === "delete" ? !document : document?.status === "ready";
  if (succeeded) return { ...item, state: "succeeded", diagnostic: undefined, error: undefined };
  const failure = action === "retry" && document ? documentFailure(document) : undefined;
  return { ...item, state: "failed",
    requestId: document?.status === "failed" ? newRequestId() : item.requestId,
    diagnostic: { ...failure, requestId: item.traceId },
    get error() {
      if (failure) return undefined;
      return document ? translate("knowledge.documentStillExistsUpstreamCheckBefore") : translate("knowledge.documentMissingRefreshToCheck");
    } };
}

/** Uses upstream identity whenever the native library can be read. */
export function knowledgeName(entry: KnowledgeEntry) { return entry.source?.name ?? entry.name; }

/** Preserves fields edited in WeKnora and the revision originally reviewed in the drawer. */
export function basicPatch(entry: KnowledgeEntry, values: BasicValues, revision = entry.revision, original = entry) {
  const patch: { revision: number; baseline: BasicValues; name?: string; description?: string } = { revision,
    baseline: { name: entry.source?.name ?? entry.name, description: entry.source?.description ?? "" } };
  if (values.name.trim() !== original.source?.name) patch.name = values.name.trim();
  if (values.description !== (original.source?.description ?? "")) patch.description = values.description;
  return patch;
}

/** Explains why an upstream library cannot be selected for this operation. */
export function sourceUnavailableReason(source: KnowledgeSource, mode: "associate" | "create") {
  if (!source.supported) return translate("knowledge.unsupportedType", { type: source.type });
  if (mode === "associate" && source.linkedResourceId) return translate("knowledge.linked");
}

/** Organization filtering affects granted audiences, never ownership or the API scope. */
export function filteredEntries(entries: KnowledgeEntry[], search: string, organizationId: string) {
  const needle = search.trim().toLocaleLowerCase();
  return entries.filter(entry => (!organizationId || entry.organizationIds === null || entry.organizationIds.includes(organizationId))
    && [knowledgeName(entry), entry.source?.description].some(value => value?.toLocaleLowerCase().includes(needle)));
}

/** Runs independent native writes and retains each request ID so failed items can be safely resumed. */
export async function runBatch<T, Result = unknown>(items: BatchItem<T>[], execute: (item: BatchItem<T>) => Promise<ApiSuccess<Result>>,
  update?: (items: BatchItem<T>[]) => void, shouldWait?: (result: Result) => boolean): Promise<BatchItem<T>[]> {
  if (items.some(item => item.state === "waiting" || item.state === "pending")) return items;
  // Continue the current pass before offering another retry. Keep receipts until actual dispatch.
  const retry = !items.some(item => item.state === "queued");
  const result = items.map(item => retry && item.state === "failed" ? { ...item, state: "queued" as const } : item);
  for (let index = 0; index < result.length; index++) {
    const item = result[index]!;
    if (item.state !== "queued") continue;
    const pending = { ...item, state: "pending" as const, error: undefined, diagnostic: undefined, traceId: undefined };
    result[index] = pending;
    update?.([...result]);
    try {
      const { data, requestId } = await execute(pending);
      result[index] = { ...pending, state: shouldWait?.(data) ? "waiting" : "succeeded", traceId: requestId };
    } catch (error) {
      result[index] = {
        ...pending, state: "failed",
        ...(error instanceof ApiError && { diagnostic: error, traceId: error.requestId }),
        get error() { return error instanceof Error ? errorMessage(error) : translate("knowledge.actionFailedTryAgain"); },
      };
    }
    update?.([...result]);
    if (result[index]!.state === "waiting") break;
  }
  return result;
}

/** Human-readable file sizes without hiding unknown source metadata. */
export function byteSize(size?: number) {
  if (size === undefined) return "—";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** States the actual read/write boundary rather than pretending an unreachable library is empty. */
export function upstreamProblem(entry: KnowledgeEntry) {
  if (entry.upstreamStatus === "missing") return translate("knowledge.upstreamLibraryMissingYouCanUnlink");
  if (entry.upstreamStatus === "unavailable") return translate("knowledge.weknoraUnavailableCannotReadCountsOr");
}

/** Keeps empty filters out of both the document query key and its request. */
export function documentQuery(page: number, query: string, status: string) {
  const filters: Record<string, string> = {};
  if (query.trim()) filters.query = query.trim();
  if (status) filters.status = status;
  return { page, filters };
}

/** Offline access changes may only remove grants; swapping to another organization adds access. */
export function isGrantReduction(previous: string[] | null, next: string[] | null, beforeUsers: string[] = [], users: string[] = []) {
  if (users.some(id => !beforeUsers.includes(id))) return false;
  if (previous !== null && (next === null || next.some(id => !previous.includes(id)))) return false;
  return users.length < beforeUsers.length || next !== null && (previous === null || next.length < previous.length);
}

/** Keeps original Markdown intact and submits the native version that the administrator actually edited. */
export function textUpdate(values: { title: string; content: string }, requestId: string, stamp: string) {
  return { title: values.title.trim(), content: values.content, requestId, stamp };
}

/** Requires an original manual document with a change marker, never a parsed preview or a file's extracted text. */
export async function editableText(api: BrowserApi, resourceId: string, documentId: string): Promise<KnowledgeTextDraft> {
  const draft = await api<KnowledgeTextDraft>(`${knowledgePath}/${resourceId}/documents/${documentId}/text`);
  if (draft?.document?.id !== documentId || draft.document.source !== "text" || typeof draft.content !== "string" || !draft.stamp) {
    throw new MessageError("knowledge.couldNotLoadAVersionedEditable");
  }
  return draft;
}

/** Unresolved writes require explicit verification; the server decides whether the evidence is sufficient. */
export function canResolveOperation(status: string) {
  return ["started", "unknown", "waiting", "uploaded", "deleting", "abandoning"].includes(status);
}

/** Keeps the explicitly selected recovery decision and its verified native locator together. */
export function resolutionPayload(revision: number, decision: "verified" | "abandon", upstreamId: string, originalStamp?: string) {
  return { revision, decision, ...(upstreamId.trim() ? { upstreamId: upstreamId.trim() } : {}),
    ...(originalStamp && { originalStamp }) };
}

export type ReplacementAbandonMode = "no-replacement" | "delete-replacement";

export type ResolutionFormInput = {
  operation: Pick<KnowledgeOperation, "kind" | "status" | "upstreamId">;
  review?: Pick<KnowledgeOperationReview, "revision" | "deleteHistoryUnconfirmed" | "original">;
  configured: boolean;
  decision?: "verified" | "abandon";
  abandonMode?: ReplacementAbandonMode;
  upstreamId: string;
  verifiedNative: boolean;
  confirmCleanup: boolean;
};

/** Derives recovery modal constraints so replacement abandonment never infers "not created" from an empty ID box. */
export function resolutionFormState(input: ResolutionFormInput) {
  const { operation, review, configured, decision, abandonMode, upstreamId, verifiedNative, confirmCleanup } = input;
  const replacement = operation.kind === "replace";
  const deletion = operation.kind === "delete";
  const reviewDeleteHistory = review?.deleteHistoryUnconfirmed === true;
  const confirmingAbandonment = replacement && operation.status === "abandoning";
  const confirmingDeletion = reviewDeleteHistory || deletion || confirmingAbandonment || (replacement && operation.status === "deleting");
  const allowVerify = reviewDeleteHistory || !replacement || operation.status !== "abandoning";
  const allowAbandon = reviewDeleteHistory || (!deletion && (!replacement || operation.status !== "deleting"));
  const replacementAbandon = replacement && decision === "abandon" && !confirmingDeletion;
  const canAbandonWithoutReplacement = replacementAbandon && !operation.upstreamId;
  const effectiveAbandonMode: ReplacementAbandonMode | undefined = !replacementAbandon
    ? undefined
    : operation.upstreamId ? "delete-replacement" : abandonMode;
  const abandonWithoutReplacement = replacementAbandon && effectiveAbandonMode === "no-replacement";
  const abandonDeleteReplacement = replacementAbandon && effectiveAbandonMode === "delete-replacement";
  const effectiveUpstreamId = confirmingDeletion ? operation.upstreamId ?? ""
    : abandonWithoutReplacement ? "" : upstreamId;
  const showUpstreamInput = !!decision && !deletion && !reviewDeleteHistory
    && (!replacementAbandon || abandonDeleteReplacement);
  const canSubmit = !!review && configured && !!decision && verifiedNative && canResolveOperation(operation.status)
    && (decision === "verified" ? allowVerify : allowAbandon)
    && (!replacementAbandon || abandonWithoutReplacement || (abandonDeleteReplacement && !!upstreamId.trim() && confirmCleanup));
  return {
    replacement, deletion, reviewDeleteHistory, confirmingAbandonment, confirmingDeletion,
    allowVerify, allowAbandon, replacementAbandon, canAbandonWithoutReplacement,
    effectiveAbandonMode, abandonWithoutReplacement, abandonDeleteReplacement,
    effectiveUpstreamId, showUpstreamInput, canSubmit,
  };
}

/** Validates and builds the recovery payload using the exact same rules as the modal submit button. */
export function buildResolutionRequest(input: ResolutionFormInput) {
  const state = resolutionFormState(input);
  const { review, configured, decision, upstreamId, verifiedNative, confirmCleanup } = input;
  if (!review || !configured || !decision || !verifiedNative || !canResolveOperation(input.operation.status)
    || (decision === "verified" ? !state.allowVerify : !state.allowAbandon)) {
    throw new MessageError("knowledge.verifyTheUpstreamResultAndChoose");
  }
  if (state.replacementAbandon && !state.effectiveAbandonMode) {
    throw new MessageError("knowledge.chooseWhetherAReplacementWasCreated");
  }
  if (state.abandonDeleteReplacement && (!upstreamId.trim() || !confirmCleanup)) {
    throw new MessageError("knowledge.enterTheVerifiedNewDocumentId");
  }
  if (state.reviewDeleteHistory) {
    return { revision: review.revision, decision, deleteTasksSettled: true as const };
  }
  return resolutionPayload(review.revision, decision, state.effectiveUpstreamId, review.original?.stamp);
}
