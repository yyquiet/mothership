import { MessageError, errorMessage, translate } from "@mothership/ui/i18n";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeSource, KnowledgeTextDraft } from "../contracts";

export const knowledgePath = "/api/knowledge";
export type BasicValues = { name: string; description: string };
export type BatchItem<T> = { id: string; label: string; value: T; requestId: string;
  state: "queued" | "pending" | "waiting" | "succeeded" | "failed"; error?: string };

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
  if (!source.supported) return source.unsupportedReason ?? translate("knowledge.unsupportedType", { type: source.type });
  if (mode === "associate" && source.linkedResourceId) return translate("knowledge.linked");
}

/** Organization filtering affects granted audiences, never ownership or the API scope. */
export function filteredEntries(entries: KnowledgeEntry[], search: string, organizationId: string) {
  const needle = search.trim().toLocaleLowerCase();
  return entries.filter(entry => (!organizationId || entry.organizationIds === null || entry.organizationIds.includes(organizationId))
    && [knowledgeName(entry), entry.source?.description].some(value => value?.toLocaleLowerCase().includes(needle)));
}

/** Runs independent native writes and retains each request ID so failed items can be safely resumed. */
export async function runBatch<T, Result = unknown>(items: BatchItem<T>[], execute: (item: BatchItem<T>) => Promise<Result>,
  update?: (items: BatchItem<T>[]) => void, shouldWait?: (result: Result) => boolean): Promise<BatchItem<T>[]> {
  const result = [...items];
  for (let index = 0; index < result.length; index++) {
    const item = result[index]!;
    if (item.state === "waiting") break;
    if (item.state === "succeeded") continue;
    result[index] = { ...item, state: "pending", error: undefined };
    update?.([...result]);
    try {
      const response = await execute(result[index]!);
      result[index] = { ...item, state: shouldWait?.(response) ? "waiting" : "succeeded", error: undefined };
    } catch (error) {
      result[index] = {
        ...item, state: "failed",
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
  if (entry.upstreamStatus === "unavailable") return entry.upstreamMessage ?? translate("knowledge.weknoraUnavailableCannotReadCountsOr");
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
export function resolutionPayload(revision: number, decision: "verified" | "abandon", upstreamId: string) {
  return { revision, decision, ...(upstreamId.trim() ? { upstreamId: upstreamId.trim() } : {}) };
}
