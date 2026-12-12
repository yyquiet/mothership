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
  if (!source.supported) return source.unsupportedReason ?? `${source.type} 类型暂不支持`;
  if (mode === "associate" && source.linkedResourceId) return "已关联";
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
  const result = items.map(item => ({ ...item }));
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
      result[index] = { ...item, state: "failed", error: error instanceof Error ? error.message : "操作失败，请重试" };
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
  if (entry.upstreamStatus === "missing") return "上游库不存在；可解除平台关联，平台不会自动创建同名空库。";
  if (entry.upstreamStatus === "unavailable") return entry.upstreamMessage ?? "无法读取 WeKnora；资料数量与配置暂不可用。";
}

/** Builds only supported, encoded server-side document filters. */
export function documentQuery(page: number, query: string, status: string) {
  const params = new URLSearchParams({ page: String(page), pageSize: "20" });
  if (query.trim()) params.set("query", query.trim());
  if (status) params.set("status", status);
  return params.toString();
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
    throw new Error("未取得带版本标记的可编辑原文，请在 WeKnora 核实此资料。");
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
