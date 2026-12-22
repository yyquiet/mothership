import { WorkspaceError } from "../types";

/** Fixed control-plane resource purpose; never accepted from management requests. */
export type RuntimeKind = "workspace" | "tool";

/** Bootstrap defaults belong to the application, not the generic Cluster service. */
export const runtimePolicies = {
  workspace: { tag: "usage:workspace", nodeName: "内置节点", leaseSeconds: 2592000, maxLeaseSeconds: 94608000 },
  tool: { tag: "usage:tool", nodeName: "tools-sandbox-node", leaseSeconds: 1800, maxLeaseSeconds: 7200 },
} as const;

/** Compares registered endpoints by canonical HTTP origin and omits credentials and URL paths from DTOs. */
export function nodeConnectionOrigin(value: string): string {
  if (!URL.canParse(value)) return "";
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) ? url.origin : "";
}

const canonical = (tag: string) => tag.normalize("NFKC").trim();
const reserved = (tag: string) => {
  const value = canonical(tag).toLowerCase();
  return value === "usage" || value.startsWith("usage:");
};

/** Unknown, conflicting and noncanonical purpose tags fail closed. */
export function poolPurpose(tags: readonly string[] | null): RuntimeKind | null {
  if (!tags) return null;
  const system = tags.filter(reserved);
  if (system.length !== 1) return null;
  return system[0] === runtimePolicies.workspace.tag ? "workspace" : system[0] === runtimePolicies.tool.tag ? "tool" : null;
}

/** Replaces caller-owned labels while the service supplies the one immutable purpose tag. */
export function poolTags(kind: RuntimeKind, input: readonly string[]): string[] {
  const tags = input.map(canonical);
  const reason = tags.length > 31 ? "COUNT" : tags.some(tag => !tag) ? "EMPTY"
    : tags.some(tag => tag.length > 64) ? "LENGTH" : tags.some(reserved) ? "RESERVED"
    : tags.some(tag => [...tag].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) ? "CONTROL" : null;
  if (reason) {
    throw new WorkspaceError(400, "自定义标签不能为空、超过 64 个字符或使用系统保留的 usage: 前缀，最多添加 31 个。", "INVALID_CUSTOM_TAG", { reason });
  }
  return [runtimePolicies[kind].tag, ...new Set(tags)];
}
