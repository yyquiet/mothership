import type { PluginSourceCode } from "./contracts";

/** Removes authentication material and restricts repository links to non-executable network schemes. */
export function sourceRepository(value: unknown): string | null {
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
