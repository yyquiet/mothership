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
  retryInput?: PluginDirectPublishInput;
  result?: { status: "published" | "publishing" }
    | { status: "failed"; message: string; input: PluginDirectPublishInput; recovery: "verify" | "retry" | "recheck" };
};

const reasons = new Map(Object.entries({
  ADMIN_REQUIRED: "当前账号没有直接发布插件的权限。",
  DEPENDENCY_SERVICE_UNAVAILABLE: "依赖服务暂不可用，请稍后重试。",
  PLUGIN_DEPENDENCY_UNAVAILABLE: "固定依赖版本不可用，请核对插件引用的企业资源。",
  SUBMISSION_CONFLICT: "同名插件已有待审核投稿，请先处理该投稿。",
  VERSION_NOT_NEW: "版本号必须高于已发布版本，请更新版本号后重新打包。",
  RESOURCE_REVISION_CHANGED: "插件信息已变化，请重新检查并确认。",
  PUBLICATION_CONFLICT: "发布状态已变化，请重新检查并确认。",
  UPLOAD_CLOSED: "该上传已关闭，请核对已发布版本。",
  UPLOAD_EXPIRED: "上传预览已过期，请重新检查。",
  UPLOAD_NOT_FOUND: "未找到上传预览，请重新检查。",
  INVALID_ARCHIVE: "无法读取插件包，请使用有效的 .tgz 文件。",
  ARCHIVE_LIMIT: "插件包大小、文件大小或文件数量超过部署限制。",
  ARCHIVE_PATH: "包内文件路径不符合分发要求。",
  ARCHIVE_TYPE: "包内包含不支持的文件类型。",
  MANIFEST: "插件清单无效，请检查 package.json。",
  MISSING_ENTRY: "缺少插件入口文件，请重新构建并打包。",
  INSTALL_SCRIPT: "插件包不能包含安装脚本。",
  SENSITIVE_FILE: "请移除包内敏感文件后重新打包。",
  DSH_VERSION: "插件与当前 DSH 版本不兼容。",
  OPEN_DEPENDENCY: "运行依赖检查未通过，请核对依赖声明及随包文件。",
  RESERVED: "包名或组件标识被系统保留。",
  STORAGE_UNAVAILABLE: "存储服务暂不可用，请重试。",
  ARCHIVE_MISMATCH: "插件包内容校验失败，请重新检查。",
  ARCHIVE_METADATA_INVALID: "插件包中的名称或描述无效，请核对清单。",
  INVALID_PACKAGE: "请选择有效的 .tgz 插件包。",
  ARTIFACT_CHANGED: "插件包内容已变化，请重新检查。",
  RESOURCE_UNAVAILABLE: "无法读取当前插件，请刷新列表后重试。",
}));

function failure(error: unknown) {
  if (!(error instanceof ApiError)) return "未收到有效响应，请重试。";
  if (error.status === 403) return "当前账号没有直接发布插件的权限。";
  if (error.code === "PUBLICATION_CONFLICT" && error.status === 422) return "发布检查未通过，请核对固定依赖版本和插件信息。";
  const location = error.details && typeof error.details === "object" && "location" in error.details && error.details.location;
  return (reasons.get(error.code ?? "") ?? error.message) + (typeof location === "string" ? " · " + location : "");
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
    if (!/\.tgz$/i.test(item.file.name) || !item.file.size) return update({ ...item, issue: "请选择非空的 .tgz 文件。" });
    try {
      const preview = await upload(item.file);
      const title = preview.current ? undefined : pluginDisplayFields(preview.definition, language).title;
      const suggested = title ? Array.from(title.trim()).slice(0, 120).join("") : preview.name;
      update({ ...item, preview, name: item.name || suggested, checked: true });
    } catch (error) {
      update({ ...item, issue: failure(error) });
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
      update({ ...item, result: { status: "failed", input, recovery, message: failure(error) } });
    }
  });
}

/** Keep skipped inputs, recheck rejected previews and never change a release with an unknown outcome. */
export function remainingUploads(items: UploadItem[]): UploadItem[] {
  return items.filter(item => item.result?.status !== "published").map(item => {
    if (item.result?.status !== "failed") return item;
    const { recovery, input, message } = item.result;
    return { ...item, result: undefined, retryInput: recovery === "verify" ? input : undefined, issue: recovery === "recheck" ? message : undefined };
  });
}
