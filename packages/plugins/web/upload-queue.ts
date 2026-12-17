import { errorMessage, translate } from "@mothership/ui/i18n";
import { pluginDisplayFields } from "./localization";
import { ApiError, newRequestId } from "@mothership/api/client";
import type { PluginDirectPublishInput, PluginUploadPreview } from "../contracts";
import type { pluginAdminApi } from "./resource";

type UploadApi = ReturnType<typeof pluginAdminApi>;

/** The browser key identifies one file selection, even when two files have the same name. */
export type UploadItem = {
  key: string;
  file: File;
  name: string;
  notes: string;
  checked: boolean;
  preview?: PluginUploadPreview;
  issue?: string;
  diagnostic?: ApiError;
  retryInput?: PluginDirectPublishInput;
  result?: { status: "published" | "publishing" }
    | { status: "failed"; diagnostic?: ApiError; message: string; input: PluginDirectPublishInput; recovery: "verify" | "retry" | "recheck" };
};


function failure(error: unknown) {
  if (!(error instanceof ApiError)) return translate("plugins.invalidResponseTryAgain");
  if (error.status === 403 && error.code === "ADMIN_REQUIRED") return translate("plugins.directPublishDenied");
  const location = error.details && typeof error.details === "object" && "location" in error.details && error.details.location;
  return errorMessage(error) + (typeof location === "string" ? " · " + location : "");
}

/** Three workers share one iterator. Each file settles independently, in its original list slot. */
async function processItems(items: UploadItem[], run: (item: UploadItem) => Promise<void>) {
  const queue = items.values();
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, async () => {
    for (const item of queue) await run(item);
  }));
}

/** Send one archive per request. The deployment supplies the actual compressed size limit. */
export function inspectPlugins(
  upload: UploadApi["upload"], items: UploadItem[], update: (item: UploadItem) => void, language?: string,
) {
  return processItems(items, async item => {
    if (!/\.tgz$/i.test(item.file.name) || !item.file.size) return update({ ...item, get issue() { return translate("plugins.chooseANonemptyTgzFile"); } });
    try {
      const preview = await upload(item.file);
      const title = preview.current ? undefined : pluginDisplayFields(preview.definition, language).title;
      const suggested = title ? Array.from(title.trim()).slice(0, 120).join("") : preview.name;
      update({ ...item, preview, name: item.name || suggested, checked: true });
    } catch (error) {
      update({ ...item, diagnostic: error instanceof ApiError ? error : undefined, get issue() { return failure(error); } });
    }
  });
}

/** Recompute duplicates on every edit so removing a conflicting version restores the survivor. */
export function uploadSelection(items: UploadItem[]) {
  const counts = new Map<string, number>();
  for (const { preview } of items) {
    const name = preview?.definition.packageName;
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const duplicate = (item: UploadItem) => (counts.get(item.preview?.definition.packageName ?? "") ?? 0) > 1;
  const selectable = (item: UploadItem) => !!item.preview && !item.issue && !duplicate(item) && !item.result;
  const valid = items.filter(selectable);
  const selected = valid.filter(item => item.checked);
  const canPublish = selected.length > 0 && selected.every(item => item.name.trim() && Array.from(item.name.trim()).length <= 120);
  return { duplicate, selectable, valid, selected, canPublish };
}

/** A stale preview needs a new check and explicit confirmation, never a replay of the old revision. */
export function retryableUpload(item: UploadItem) {
  return item.result?.status === "failed" && item.result.recovery !== "recheck";
}

/** A lost receipt may mean the release committed. Keep the exact confirmed body for retries. */
export function publishPlugins(publish: UploadApi["publishUpload"], items: UploadItem[], update: (item: UploadItem) => void, retry: boolean) {
  const { selected, canPublish } = uploadSelection(items);
  const targets = retry ? items.filter(retryableUpload) : canPublish ? selected : [];
  return processItems(targets, async item => {
    const { preview } = item;
    if (!preview) return;
    const input = item.result?.status === "failed" ? item.result.input : item.retryInput ?? {
      operationId: newRequestId(), artifactSha256: preview.definition.sha256,
      resourceRevision: preview.current?.revision ?? null, name: item.name.trim(), notes: item.notes.trim(),
    };
    update({ ...item, result: { status: "publishing" } });
    try {
      await publish(preview.id, input);
      update({ ...item, result: { status: "published" } });
    } catch (error) {
      const recovery = !(error instanceof ApiError) || error.status >= 500 ? "verify"
        : [408, 425, 429].includes(error.status) ? "retry" : "recheck";
      update({ ...item, result: { status: "failed", input, recovery, diagnostic: error instanceof ApiError ? error : undefined, get message() { return failure(error); } } });
    }
  });
}

/** Keep skipped inputs, recheck rejected previews and never change a release with an unknown outcome. */
export function remainingUploads(items: UploadItem[]): UploadItem[] {
  return items.filter(item => item.result?.status !== "published").map(item => {
    if (item.result?.status !== "failed") return item;
    const { result } = item;
    const { recovery, input } = result;
    return { ...item, result: undefined, diagnostic: recovery === "recheck" ? result.diagnostic : undefined, retryInput: recovery === "verify" ? input : undefined, get issue() { return recovery === "recheck" ? result.message : undefined; } };
  });
}
