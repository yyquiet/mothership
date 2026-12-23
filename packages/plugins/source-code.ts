import type { PluginSourceCode } from "./contracts";

/** Removes authentication material and restricts repository links to non-executable network schemes. */
export function sourceRepository(value: unknown): string | null {
  // oxlint-disable-next-line no-control-regex -- 拒绝仓库地址中的控制字符。
  if (typeof value !== "string" || value.length > 2048 || /[\s\x00-\x1f\x7f]/.test(value)) return null;
  let text = value.replace(/^git\+(?=https?:|ssh:)/, "");
  const scp = /^[^@/:]+@([\w.-]+):([^/].*)$/.exec(text);
  if (scp && !text.includes("://")) text = "ssh://" + scp[1] + "/" + scp[2];
  try {
    const url = new URL(text);
    if (!["https:", "http:", "ssh:"].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) return null;
    url.username = ""; url.password = ""; url.search = ""; url.hash = "";
    return url.href;
  } catch { return null; }
}

/** Distinguishes an identified repository root from a missing source location. */
export function sourceDirectoryLabel(value: string | null): string {
  return value === "." ? "仓库根目录" : value || "未识别";
}

/** Produces independent informational states, never a distribution or authorization decision. */
export function pluginSourceNotices(source: PluginSourceCode): { state: Exclude<PluginSourceCode["git"], "available"> | "dirty" | "unknown" | PluginSourceCode["push"]; label: string; kind: "default" | "warning" | "success"; detail: string }[] {
  const base = {
    "not-installed": ["未识别到 Git 信息", "未识别到 Git 信息，不影响本次投稿。"],
    "not-repository": ["未关联 Git", "没有识别到本地 Git 仓库，可继续投稿。"],
    unreadable: ["Git 信息未能读取", "未能完成本次读取，可重试或继续投稿。"],
    declared: ["仅有仓库声明", "地址来自包内声明，未定位到完整源码项目或验证提交。"],
  } as const;
  if (source.git !== "available") {
    const [label, detail] = base[source.git];
    return [{ state: source.git, label, detail, kind: source.git === "unreadable" ? "warning" : "default" }];
  }
  const result: ReturnType<typeof pluginSourceNotices> = [];
  if (source.worktree === "dirty") result.push({ state: "dirty", label: "仓库有未提交改动", kind: "warning", detail: "当前 commit 可能无法完整还原工作区源码，建议提交并推送；仍可继续投稿。" });
  else if (source.worktree === "unknown") result.push({ state: "unknown", label: "工作区状态未验证", kind: "warning", detail: "未确认是否还有未提交改动，可继续投稿。" });
  const push = {
    pushed: ["当前提交已推送", "已在选定远端分支历史中确认当前提交。", "success"],
    "not-pushed": ["当前提交未推送", "建议先推送到远端，也可以继续投稿。", "warning"],
    unverified: ["远端状态未验证", "网络、权限或提交历史不足，不能据此判为未推送；可重试或继续。", "warning"],
    "not-configured": ["未配置远端", "可自行配置远端仓库，也可以继续投稿。", "default"],
  } as const;
  const [label, detail, kind] = push[source.push];
  result.push({ state: source.push, label, detail, kind });
  return result;
}

// oxlint-disable-next-line no-control-regex -- 来源元数据必须是无控制字符的合法 Unicode 文本。
const cleanText = (v: unknown, length: number): v is string => typeof v === "string" && v.length <= length && !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(v);
const choices = <T extends string>(value: unknown, allowed: readonly T[]): value is T => allowed.includes(value as T);
const invalid = (): never => { throw new TypeError("invalid-source-code"); };

/** Validates and bounds untrusted author metadata before freezing it outside the public plugin definition. */
export function normalizePluginSourceCode(value: unknown): PluginSourceCode[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 32) return invalid();
  const seen = new Set<string>();
  return value.map(input => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
    const p = input as Record<string, unknown>;
    if (!cleanText(p.projectId, 300) || !/^(?:installed\/(?:@[\w.-]+\/)?[\w.-]+|workspace(?:\/[^/\\:]+)?|directory\/[a-f0-9-]{36})$/.test(p.projectId)
      || seen.has(p.projectId) || !cleanText(p.packageName, 214) || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(p.packageName)
      || !choices(p.git, ["available", "not-installed", "not-repository", "unreadable", "declared"] as const)
      || !choices(p.worktree, ["clean", "dirty", "unknown"] as const)
      || !choices(p.push, ["pushed", "not-pushed", "unverified", "not-configured"] as const)
      || !cleanText(p.checkedAt, 32) || !/^\d{4}-\d\d-\d\dT/.test(p.checkedAt) || !Number.isFinite(Date.parse(p.checkedAt))) return invalid();
    seen.add(p.projectId);
    const optional = (key: string, max: number) => p[key] == null ? null : cleanText(p[key], max) ? p[key] as string : invalid();
    const directory = optional("directory", 600), commit = optional("commit", 64);
    if (directory !== null && (directory !== "." && (directory.split("/").some(part => !part || part === "." || part === ".." || part === ".git")
      || /[\\:]/.test(directory)))) return invalid();
    if (commit !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return invalid();
    return { projectId: p.projectId, packageName: p.packageName, repository: sourceRepository(p.repository), directory,
      commit, branch: optional("branch", 200), remote: optional("remote", 300), git: p.git, worktree: p.worktree, push: p.push,
      checkedAt: new Date(p.checkedAt).toISOString() };
  });
}
