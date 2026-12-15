import type { Manifest } from "@mothership/console-sdk";

/** 只需重启的能力：登录外观、企业目录、知识库策略和资源协议由启动阶段发布。 */
export function requiresRestart(manifest: Manifest) {
  return !!manifest.appearance || !!manifest.directory || !!manifest.knowledgePolicy || manifest.resources.length > 0 ||
    ["appearance", "directory", "knowledge.policy", "resources"].some(point => manifest.requires.includes(point));
}

/** 安装、启停与版本选择的结果；可热切换的包直接生效，不要求重启控制台。 */
export type SelectionResult = { id: string; revision: number; applied: boolean; requiresRestart: boolean; failure?: string };

/** 宿主规定的最低平台权限。清单的 access 和 requires 只能在此基础上收窄受众。 */
export const slotDefinitions: Record<Manifest["slots"][number]["at"], { title: string; permissions: readonly string[] }> = {
  "knowledge.detail.tabs": { title: "知识库详情", permissions: ["extension.read", "knowledge.read"] },
  "header.actions": { title: "顶栏", permissions: [] },
  "account.menu": { title: "账号菜单", permissions: [] },
};

/** Account-filtered navigation and operations. Bound pages use only the resource URL. */
export type CatalogItem = Pick<Manifest, "slots" | "operations" | "key" | "groups" | "directory"> & {
  pages: (Manifest["pages"][number] & { resourceType?: string })[];
  /** 仅存在已授权组织贡献时返回，加载模块和调用组织操作都要重新校验。 */
  organizationId?: string;
  id: string;
  generation: string;
  digest: string;
};
/** Artifact metadata without configuration values. */
export type Candidate = { manifest: Manifest; digest: string };
/** Null counts indicate unavailable or restricted data, never zero impact. */
export type ExtensionImpact = {
  resources: number | null;
  versions: number | null;
  grants: number | null;
  references: number | null;
  referenceLabels?: string[];
};
/** Persisted intent is separate from the code activated by the last startup. */
export type Installation = {
  id: string;
  key: string;
  revision: number;
  configRevision: number;
  desired: string | null;
  running: string | null;
  uninstalled: boolean;
  cleanupPending: boolean;
  failure: string | null;
  history: (Candidate & { available: boolean })[];
  bindings: number;
  impact?: ExtensionImpact;
};
/** Startup manifest from the actual host, including deployment-dependent entries. */
export type Builtin = { key: string; configured: boolean; conditional: boolean };
/** Management-only inventory. The snapshot identifies the exact intent being confirmed. */
export type Summary = {
  items: Installation[];
  storage: boolean;
  safe: boolean;
  sdkVersion: string;
  builtins: Builtin[];
  hasDirectory: boolean;
  restart: { mode: "automatic" | "manual" | "denied"; bootId: string; snapshot: string; pending: boolean };
};
