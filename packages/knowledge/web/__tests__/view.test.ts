import { currentLanguage, failureMessage, selectLanguage } from "@mothership/ui/i18n";
import { ApiError } from "@mothership/api/client";
import { describe, expect, test } from "bun:test";
import type { KnowledgeDocument, KnowledgeEntry, KnowledgeSource } from "../../contracts";
import type { BrowserApi } from "@mothership/ui";
import { basicPatch, buildResolutionRequest, documentFailure, documentStage, filteredEntries, sourceUnavailableReason, runBatch, settleDocument,
  isGrantReduction, textUpdate, editableText, canResolveOperation, resolutionFormState, resolutionPayload, type BatchItem } from "../view";

const source: KnowledgeSource = { id: "native-1", name: "上游名称", description: "上游说明", type: "document", supported: true,
  configuration: { chunkSize: 800, ocrEnabled: true }, documents: { total: 3, ready: 1, processing: 1, failed: 1 } };
const entry = { id: "platform-1", name: "旧平台名称", source, organizationIds: ["org-a"], revision: 4 } as KnowledgeEntry;

describe("knowledge management view behavior", () => {
  test("sends only changed basic fields and keeps the reviewed revision", () => {
    const baseline = { name: "上游名称", description: "上游说明" };
    expect(basicPatch(entry, { name: "上游名称", description: "新说明" })).toEqual({ revision: 4, baseline, description: "新说明" });
    expect(basicPatch(entry, { name: " 新名称 ", description: "上游说明" })).toEqual({ revision: 4, baseline, name: "新名称" });
    expect(basicPatch(entry, { name: "上游名称", description: "上游说明" })).toEqual({ revision: 4, baseline });
    const fresh = { ...entry, revision: 9, source: { ...source, name: "另一管理员的名称", description: "另一管理员的说明" } };
    expect(basicPatch(fresh, { name: "上游名称", description: "新说明" }, 9, entry)).toEqual({ revision: 9,
      baseline: { name: "另一管理员的名称", description: "另一管理员的说明" }, description: "新说明" });
  });
  test("disables linked and unsupported sources without preventing linked libraries from serving as configuration templates", () => {
    expect(sourceUnavailableReason({ ...source, linkedResourceId: "platform-1" }, "associate")).toBeDefined();
    expect(sourceUnavailableReason({ ...source, linkedResourceId: "platform-1" }, "create")).toBeUndefined();
    expect(sourceUnavailableReason({ ...source, supported: false, type: "faq" }, "create")).toBeDefined();
  });
  test("filters current upstream names and grants, including all-organization grants", () => {
    const all = { ...entry, id: "platform-2", source: { ...source, name: "全局政策", description: "政策说明" }, organizationIds: null };
    expect(filteredEntries([entry, all], " 上游 ", "org-a").map(item => item.id)).toEqual(["platform-1"]);
    expect(filteredEntries([entry, all], "", "org-b").map(item => item.id)).toEqual(["platform-2"]);
    expect(filteredEntries([entry], "旧平台名称", "")).toEqual([]);
  });
  test("preserves partial results and retries only failures with their original request IDs", async () => {
    const items: BatchItem<string>[] = ["a", "b"].map(value => ({ id: value, label: value, value, requestId: "request-" + value, state: "queued" }));
    let failB = true;
    const effects: string[] = [];
    const execute = async (item: BatchItem<string>) => {
      if (item.value === "b" && failB) throw new Error("原生服务拒绝文件");
      effects.push(item.requestId);
      return { data: null, requestId: "trace-" + item.value };
    };
    const first = await runBatch(items, execute);
    expect(first.map(item => [item.state, item.error])).toEqual([["succeeded", undefined], ["failed", "原生服务拒绝文件"]]);
    failB = false;
    const retry = await runBatch(first, execute);
    expect(retry.map(item => item.state)).toEqual(["succeeded", "succeeded"]);
    expect(effects).toEqual(["request-a", "request-b"]);
  });
  test("distinguishes revoking access from adding grants while upstream is unavailable", () => {
    expect(isGrantReduction(null, ["org-a"])).toBe(true);
    expect(isGrantReduction(null, null, ["user"], [])).toBe(true);
    expect(isGrantReduction([], [], ["user"], [])).toBe(true);
    expect(isGrantReduction(null, [], [], ["user"])).toBe(false);
    expect(isGrantReduction(["org-a", "org-b"], ["org-a"])).toBe(true);
    expect(isGrantReduction(["org-a"], [])).toBe(true);
    expect(isGrantReduction(["org-a"], ["org-a", "org-b"])).toBe(false);
    expect(isGrantReduction([], null)).toBe(false);
    expect(isGrantReduction(["org-a"], ["org-b"])).toBe(false);
  });
  test("leaves later document writes unsubmitted while an accepted item is still processing", async () => {
    const items: BatchItem<string>[] = ["a", "b"].map(value => ({ id: value, label: value, value, requestId: "request-" + value, state: "queued" }));
    const effects: string[] = [];
    const execute = async (item: BatchItem<string>) => { effects.push(item.value); return { data: { processing: true }, requestId: "trace-" + item.value }; };
    const first = await runBatch(items, execute, undefined, result => result.processing);
    expect(first.map(item => item.state)).toEqual(["waiting", "queued"]);
    expect(first[0].traceId).toBe("trace-a");
    await runBatch(first, execute, undefined, result => result.processing);
    expect(effects).toEqual(["a"]);
    const second = await runBatch(first.map(item => item.id === "a" ? { ...item, state: "succeeded" as const } : item), execute, undefined, result => result.processing);
    expect(second.map(item => item.state)).toEqual(["succeeded", "waiting"]);
    expect(effects).toEqual(["a", "b"]);
  });
  test("preserves raw Markdown bytes and the original version when only a text title changes", () => {
    const content = "# 手工正文\r\n[文档](https://example.test/a?q=1)\n![图片](https://example.test/image.png)\n\n重复段落。\n";
    expect(textUpdate({ title: " 新标题 ", content }, "operation-1", "native-stamp-7")).toEqual({
      title: "新标题", content, requestId: "operation-1", stamp: "native-stamp-7",
    });
  });
  test("reads a versioned original text before opening an editor and rejects non-editable metadata", async () => {
    const content = "[原链接](https://example.test)\r\n![原图](https://example.test/image.png)\n";
    const document = { id: "manual-1", source: "text", title: "原文标题", status: "ready", canRetry: false } as const;
    const api = (async (path: string) => path.endsWith("/text") ? { document, content, stamp: "manual-stamp" }
      : { document, content: "脱敏后的重叠分块" }) as BrowserApi;
    const draft = await editableText(api, "library-1", "manual-1");
    expect(draft).toEqual({ document, content, stamp: "manual-stamp" });
    expect(textUpdate({ title: "改标题", content: draft.content }, "write-1", draft.stamp).content).toBe(content);
    const invalid = (async () => ({ document: { ...document, source: "file" }, content, stamp: "manual-stamp" })) as unknown as BrowserApi;
    await expect(editableText(invalid, "library-1", "manual-1")).rejects.toThrow();
  });
  test("offers explicit verification for unresolved writes without treating a completed task as recoverable", () => {
    expect(["started", "unknown", "waiting", "uploaded", "deleting", "abandoning"].map(canResolveOperation)).toEqual([true, true, true, true, true, true]);
    expect(["complete", "resolved", "abandoned", "rejected", "failed", "pending"].map(canResolveOperation)).toEqual([false, false, false, false, false, false]);
  });
  test("retains the verified new document ID for either recovery decision", () => {
    expect(resolutionPayload(7, "verified", " actual-new-document ")).toEqual({ revision: 7, decision: "verified", upstreamId: "actual-new-document" });
    expect(resolutionPayload(7, "abandon", " actual-new-document ")).toEqual({ revision: 7, decision: "abandon", upstreamId: "actual-new-document" });
    expect(resolutionPayload(7, "abandon", "  ")).toEqual({ revision: 7, decision: "abandon" });
    expect(resolutionPayload(7, "verified", "new", "reviewed-stamp")).toEqual({
      revision: 7, decision: "verified", upstreamId: "new", originalStamp: "reviewed-stamp",
    });
  });
});

test("only a retried item replaces its HTTP diagnostic, preserving the operation id and prior receipt", async () => {
  const items: BatchItem<string>[] = ["a", "b"].map(id => ({ id, label: id, value: id, requestId: "op-" + id, state: "queued" }));
  const detail = { params: { reason: "UNCONFIRMED" } };
  const err = new ApiError(503, "unknown", "OPERATION_UNKNOWN", "trace-b", detail);
  const first = await runBatch(items, async item => {
    if (item.id === "b") throw err;
    return { data: null, requestId: "trace-a" };
  });
  expect(first[1].diagnostic).toBe(err);
  const retry = await runBatch(first, async item => {
    expect(item.requestId).toBe("op-b");
    expect(item.diagnostic).toBeUndefined();
    throw new ApiError(409, "unknown", "OPERATION_UNKNOWN", "trace-b2", detail);
  });
  expect(retry[0]).toBe(first[0]);
  expect(retry[1].diagnostic).toMatchObject({ requestId: "trace-b2", status: 409, details: detail });
  expect(first[1].diagnostic?.requestId).toBe("trace-b");
  const done = await runBatch(retry, async () => ({ data: null, requestId: "trace-b3" }));
  expect(done[1].diagnostic).toBeUndefined();
  expect(done[1].traceId).toBe("trace-b3");
});

test("a failed processing poll keeps the submitted HTTP trace separate from the next operation id", () => {
  const value = { id: "d", status: "failed", title: "T", source: "file", canRetry: true } as const;
  const waiting = { id: "d", label: "T", value, state: "waiting", requestId: "operation", traceId: "write-trace" } as const;
  const failed = settleDocument(waiting, "retry", value);
  expect(failed.requestId).not.toBe("operation");
  expect(failed.diagnostic).toEqual({ requestId: "write-trace", code: "KNOWLEDGE_DOCUMENT_PROCESSING_FAILED", message: undefined });
  const deleted = settleDocument(waiting, "delete");
  expect(deleted.state).toBe("succeeded");
  expect(deleted.diagnostic).toBeUndefined();
});

test("document outcomes use structured status for legacy responses and switch language without a new read", () => {
  const previous = currentLanguage();
  const doc = { id: "d", status: "failed", title: "T", source: "file", canRetry: true, error: "Native document processing failed" } as const;
  const cancelled = documentFailure({ ...doc, stage: "cancelled" })!;
  const failed = documentFailure({ ...doc, stage: "failed" })!;
  try {
    selectLanguage("zh-CN");
    expect(failureMessage(cancelled)).toContain("取消");
    expect(failureMessage(failed)).toContain("未能处理");
    expect(documentStage("finalizing")).toContain("处理");
    expect(documentStage("failed")).toBeUndefined();
    selectLanguage("en-US");
    expect(failureMessage(cancelled)).toContain("cancelled");
    expect(failureMessage(failed)).toContain("could not process");
    expect(documentStage("finalizing")).toBe("Finalizing");
  } finally { selectLanguage(previous); }
});

test("stored batch failures use the current language without replaying the request", async () => {
  const previous = currentLanguage();
  const [result] = await runBatch([{ id: "file", label: "File", value: "file", requestId: "request", state: "queued" }],
    async () => { throw new ApiError(409, "账号已变更", "ACCOUNT_CHANGED"); });
  try {
    selectLanguage("en-US");
    expect(result.error).toContain("another tab");
    selectLanguage("zh-CN");
    expect(result.error).toContain("其他标签页");
  } finally {
    selectLanguage(previous);
  }
});

test("continuation submits queued documents before retrying a persistent failure, once per pass", async () => {
  const items = ["a", "b", "c"].map(id => ({ id, label: id, value: {
    id, title: id, source: "file", status: "failed", canRetry: true,
  }, requestId: id, state: "queued" } as const));
  const calls: string[] = [];
  const submit = (rows: BatchItem<KnowledgeDocument>[]) => runBatch(rows, async item => {
    calls.push(item.id);
    return { data: item.id !== "c", requestId: "trace-" + calls.length };
  }, undefined, waiting => waiting);
  const first = await submit(items);
  const failed = settleDocument(first[0], "retry", items[0].value);
  const second = await submit([failed, ...first.slice(1)]);
  expect(second[0]).toBe(failed);
  expect(second[0].diagnostic?.requestId).toBe("trace-1");
  const third = await submit([failed, settleDocument(second[1], "retry", items[1].value), second[2]]);
  expect(calls).toEqual(["a", "b", "c"]);
  const retry = await submit(third);
  expect(retry[1].diagnostic?.requestId).toBe("trace-2");
  const continued = await submit([settleDocument(retry[0], "retry", items[0].value), ...retry.slice(1)]);
  expect(continued[2]).toBe(third[2]);
  expect(calls).toEqual(["a", "b", "c", "a", "b"]);
});

test("replacement abandonment requires explicit confirmation to omit upstreamId and still guards deletion path", () => {
  const unknownReplace = { kind: "replace", status: "unknown", upstreamId: undefined };
  const review = { revision: 5, original: { title: "Old", stamp: "stamp-1" } };
  const base = { operation: unknownReplace, review, configured: true, decision: "abandon" as const, upstreamId: "", verifiedNative: true, confirmCleanup: false };

  // Never infer "not created" just because the ID box is empty.
  expect(resolutionFormState(base)).toMatchObject({ canAbandonWithoutReplacement: true, abandonWithoutReplacement: false, abandonDeleteReplacement: false, canSubmit: false });
  expect(() => buildResolutionRequest(base)).toThrow();

  // Explicit "no-replacement" path allows submitting without upstreamId or delete confirmation, and strips any draft ID.
  const noReplacement = { ...base, abandonMode: "no-replacement" as const, upstreamId: "stale-draft-id" };
  expect(resolutionFormState(noReplacement)).toMatchObject({ abandonWithoutReplacement: true, showUpstreamInput: false, canSubmit: true });
  expect(buildResolutionRequest(noReplacement)).toEqual({ revision: 5, decision: "abandon", originalStamp: "stamp-1" });
  expect(resolutionFormState({ ...noReplacement, verifiedNative: false }).canSubmit).toBe(false);

  // Explicit "delete-replacement" path requires both a verified ID and permanent deletion confirmation.
  const deleteReplacement = { ...base, abandonMode: "delete-replacement" as const };
  expect(resolutionFormState(deleteReplacement)).toMatchObject({ abandonDeleteReplacement: true, showUpstreamInput: true, canSubmit: false });
  expect(() => buildResolutionRequest(deleteReplacement)).toThrow();
  expect(resolutionFormState({ ...deleteReplacement, upstreamId: "new-doc" }).canSubmit).toBe(false);
  expect(() => buildResolutionRequest({ ...deleteReplacement, upstreamId: "new-doc" })).toThrow();
  expect(resolutionFormState({ ...deleteReplacement, upstreamId: " new-doc ", confirmCleanup: true }).canSubmit).toBe(true);
  expect(buildResolutionRequest({ ...deleteReplacement, upstreamId: " new-doc ", confirmCleanup: true })).toEqual({
    revision: 5, decision: "abandon", upstreamId: "new-doc", originalStamp: "stamp-1",
  });

  // When the server already recorded a replacement ID, the "no-replacement" path is unavailable.
  const knownReplace = { ...base, operation: { kind: "replace", status: "uploaded", upstreamId: "recorded-new" }, abandonMode: "no-replacement" as const };
  expect(resolutionFormState(knownReplace)).toMatchObject({ canAbandonWithoutReplacement: false, abandonDeleteReplacement: true, canSubmit: false });
  expect(() => buildResolutionRequest(knownReplace)).toThrow();
  expect(buildResolutionRequest({ ...knownReplace, upstreamId: "recorded-new", confirmCleanup: true })).toEqual({
    revision: 5, decision: "abandon", upstreamId: "recorded-new", originalStamp: "stamp-1",
  });
});
