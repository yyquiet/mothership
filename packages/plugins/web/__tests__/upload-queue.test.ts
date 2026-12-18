import { currentLanguage, errorMessage, selectLanguage } from "@mothership/ui/i18n";
import { expect, test } from "bun:test";
import { ApiError } from "@mothership/api/client";
import type { PluginApprovalReply, PluginDirectPublishInput, PluginUploadPreview } from "../../contracts";
import { pluginDisplayFields } from "../localization";
import { canUploadPlugins } from "../resource";
import { inspectPlugins, publishPlugins, remainingUploads, uploadSelection, type UploadItem } from "../upload-queue";

function preview(id: string, packageName = id): PluginUploadPreview {
  return {
    id, name: id, current: null, dependencyWarnings: [], expiresAt: "2026-12-03T08:30:00Z",
    definition: { format: 1, artifactId: id, packageName, packageVersion: "1.0.0", sha256: "a".repeat(64), size: 4,
      dshRange: "^0.2.2", description: "", files: [], dependencies: [], bundledDependencies: [] },
  };
}

function item(key: string, name = key + ".tgz"): UploadItem {
  return { key, file: new File(["test"], name), name: "", checked: false, notes: "" };
}

function ready(key: string, packageName = key): UploadItem {
  return { ...item(key), name: key, checked: true, preview: preview(key, packageName) };
}

function receipt(id: string): PluginApprovalReply {
  return { id, resourceId: id, number: 1, name: id, definition: preview(id).definition,
    notes: null, publishedAt: "2026-12-03T08:30:00Z", withdrawnAt: null };
}

test("upload requires all four scopes and is independent of review, grant and enable", () => {
  const required = ["plugin.read", "plugin.write", "plugin.upload", "plugin.publish"];
  const permissions = Object.fromEntries(required.map(key => [key, "all" as const]));
  expect(canUploadPlugins(permissions)).toBe(true);
  expect(canUploadPlugins({ ...permissions, "plugin.upload": "organization" })).toBe(false);
  for (const key of required) {
    const incomplete = { ...permissions };
    delete incomplete[key];
    expect(canUploadPlugins({ ...incomplete, "plugin.review": "all", "plugin.enable": "all", "plugin.grant": "all" })).toBe(false);
  }
});

test("independent archive checks have bounded concurrency and isolate bad input and server conflicts", async () => {
  let active = 0;
  let max = 0;
  const items = ["a", "b", "c", "pending", "old", "d"].map(key => item(key));
  items.push(item("wrong", "file.tar"), { ...item("empty"), file: new File([], "empty.tgz") });
  const inspected: UploadItem[] = [];
  await inspectPlugins(async file => {
    active++;
    max = Math.max(active, max);
    await Promise.resolve();
    active--;
    if (file.name === "pending.tgz") throw new ApiError(409, "冲突", "SUBMISSION_CONFLICT");
    if (file.name === "old.tgz") throw new ApiError(409, "冲突", "VERSION_NOT_NEW");
    return preview(file.name);
  }, items, row => inspected.push(row));
  expect(max).toBe(3);
  expect(inspected).toHaveLength(items.length);
  expect(inspected.find(row => row.key === "pending")?.issue).toContain("待审核");
  expect(inspected.find(row => row.key === "old")?.issue).toContain("版本号");
  expect(uploadSelection(inspected).selected.map(row => row.key).sort()).toEqual(["a", "b", "c", "d"]);
});

test("block every duplicate package until removal, even across different filenames and versions", () => {
  const first = ready("first", "shared");
  const next = ready("next", "shared");
  next.preview!.definition.packageVersion = "2.0.0";
  const other = ready("other");
  expect(uploadSelection([first, next, other]).selected).toEqual([other]);
  expect(uploadSelection([first, { ...next, checked: false }]).canPublish).toBe(false);
  expect(uploadSelection([first]).selected).toEqual([first]);
  expect(uploadSelection([{ ...first, name: "  " }]).canPublish).toBe(false);
});

test("retry replays the lost receipt only, keeping revisions, digest, edits and operation ID", async () => {
  const update = ready("upgrade");
  update.preview!.current = { id: "plugin", revision: 3, packageVersion: "0.9.0", enabled: true, withdrawnAt: null, organizationIds: null, userIds: [] };
  update.name = " New name ";
  update.notes = "Fix";
  let rows = [ready("first"), update, { ...ready("unchecked"), checked: false }, { ...item("bad"), issue: "invalid" }];
  const calls: { id: string; input: PluginDirectPublishInput }[] = [];
  async function publish(id: string, input: PluginDirectPublishInput) {
    calls.push({ id, input });
    if (id === "upgrade" && calls.length === 2) throw new TypeError("network");
    return receipt(id);
  }
  const write = (next: UploadItem) => { rows = rows.map(row => row.key === next.key ? next : row); };
  await publishPlugins(publish, rows, write, false);
  expect(calls.map(call => call.id)).toEqual(["first", "upgrade"]);
  expect(calls[0].input.resourceRevision).toBeNull();
  expect(calls[1].input).toMatchObject({ resourceRevision: 3, artifactSha256: update.preview!.definition.sha256, name: "New name", notes: "Fix" });
  expect(calls[0].input.operationId).not.toBe(calls[1].input.operationId);
  expect(remainingUploads(rows)[0].retryInput).toEqual(calls[1].input);
  await publishPlugins(publish, rows, write, true);
  expect(calls).toHaveLength(3);
  expect(calls[2]).toEqual(calls[1]);
  expect(rows.map(row => row.result?.status)).toEqual(["published", "published", undefined, undefined]);
  expect(remainingUploads(rows).map(row => row.key)).toEqual(["unchecked", "bad"]);
});

test("rejected previews must be rechecked before they can be selected again", async () => {
  let row = ready("changed");
  let requests = 0;
  async function publish(): Promise<never> {
    requests++;
    throw new ApiError(409, "冲突", "RESOURCE_REVISION_CHANGED", "recheck-id");
  }
  await publishPlugins(publish, [row], next => { row = next; }, false);
  await publishPlugins(publish, [row], next => { row = next; }, true);
  expect(requests).toBe(1);
  const remaining = remainingUploads([row]);
  expect(remaining[0].issue).toContain("重新检查");
  expect(remaining[0].diagnostic?.requestId).toBe("recheck-id");
  expect(uploadSelection(remaining).canPublish).toBe(false);
});

test("upload defaults follow console language and keep overrides when rechecking or upgrading", async () => {
  const data = preview("Notes");
  data.definition.localized = {
    en: { title: "Notes", description: "Notes in English" },
    zh: { title: "中文名称", description: "中文说明" },
  };
  const rows: UploadItem[] = [];
  const check = (language: string, name = "") => inspectPlugins(async () => data,
    [{ ...item("bundle"), name }], row => rows.push(row), language);
  await check("zh-CN");
  await check("en-US");
  await check("zh-Hant", "自定义名称");
  data.current = { id: "existing", revision: 2, packageVersion: "0.9.0", withdrawnAt: null, enabled: false, organizationIds: [], userIds: [] };
  data.name = "上次发布的名称";
  await check("zh-CN");
  expect(rows.map(row => row.name)).toEqual(["中文名称", "Notes", "自定义名称", "上次发布的名称"]);
});

test("each localized field falls back to English, then to legacy metadata", () => {
  const definition = preview("Notes").definition;
  definition.description = "Manifest description";
  expect(pluginDisplayFields(definition, "zh")).toEqual({ title: undefined, description: "Manifest description" });
  definition.localized = {
    en: { title: "Notes", description: "English description" },
    zh: { title: "便签" },
    ja: { description: "日本語" },
  };
  expect(pluginDisplayFields(definition, "zh-CN")).toEqual({ title: "便签", description: "English description" });
  expect(pluginDisplayFields(definition, "ja-JP")).toEqual({ title: "Notes", description: "日本語" });
  expect(pluginDisplayFields(definition, "fr")).toEqual({ title: "Notes", description: "English description" });
});

test("default titles respect the 120-character limit without splitting Unicode characters", async () => {
  const data = preview("Notes");
  data.definition.localized = { zh: { title: "🐋".repeat(121) } };
  const rows: UploadItem[] = [];
  await inspectPlugins(async () => data, [item("notes")], row => rows.push(row), "zh-CN");
  expect(rows[0].name).toBe("🐋".repeat(120));
  expect(uploadSelection(rows).canPublish).toBe(true);
});

test("a rejected package follows the chosen language without another inspection", async () => {
  const previous = currentLanguage();
  const results: UploadItem[] = [];
  await inspectPlugins(async () => { throw new Error("unexpected upload"); }, [item("empty", "empty.zip")], row => results.push(row));
  try {
    selectLanguage("zh-CN");
    expect(results[0].issue).toContain("请选择非空");
    selectLanguage("en-US");
    expect(results[0].issue).toContain("nonempty .tgz");
  } finally {
    selectLanguage(previous);
  }
});

test("only the direct upload flow attributes ADMIN_REQUIRED to direct publication", async () => {
  const previous = currentLanguage();
  const denied = new ApiError(403, "没有操作权限", "ADMIN_REQUIRED");
  const results: UploadItem[] = [];
  await inspectPlugins(async () => { throw denied; }, [item("bundle")], row => results.push(row));
  try {
    selectLanguage("zh-CN");
    expect(errorMessage(denied)).toBe("当前账号没有执行此插件操作的权限。");
    expect(results[0].issue).toContain("直接发布");
    selectLanguage("en-US");
    expect(errorMessage(denied)).toBe("You do not have permission to perform this plugin action.");
    expect(results[0].issue).toContain("publish plugins directly");
  } finally {
    selectLanguage(previous);
  }
});
