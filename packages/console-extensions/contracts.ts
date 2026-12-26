import type { FailureParams } from "@mothership/api/contracts";
import type { ConfigScope, Contracts, FeatureDependency, FeatureState, FeatureStatus, Manifest } from "@mothership/console-sdk";

export type ModelIssue = "modelMissing" | "modelDisabled" | "budgetPaused" | "budgetEmpty" | "gatewayUnavailable" | "spendUnconfirmed" | "modelStateUnconfirmed";
export type FeatureIssue = ModelIssue | "serviceMissing" | "serviceDown" | "backgroundDenied" | "schedulerOff" | "storageDown";
export type FeatureReport = {
  status: FeatureStatus;
  dependencies: (FeatureDependency & { issues: FeatureIssue[]; disabledTasks?: string[]; affectedTasks?: string[] })[];
};
/** The colon keeps this member choice outside the SDK extension-key namespace. */
export const builtinForestKey = "builtin:forest";

export type ThemeImpact = { revision: number; isDefault: boolean; allowed: boolean; selections: number };
export type ThemeConfirmation = Pick<ThemeImpact, "revision" | "selections">;

export type EventDetails = {
  theme?: { key: string; before: ThemeImpact; after: ThemeImpact };
  features?: string[]; entry?: string; code?: string; trace?: string; reasons?: FeatureIssue[];
  modelId?: string; previous?: number; budget?: number; paused?: boolean; methods?: string[]; provider?: string | null;
};
export type AuditEntry = { id: string; action: string; actorId: string | null; at: string; digest: string | null; details: EventDetails | null };

export type LoadFailureRecord = { code: string; params?: FailureParams };

type ServiceFloor = { access: string; requires: string[]; background: string[] };

/** 键为调用方安装 ID / 别名 / 契约。无记录才允许首次自动选择；null 表示管理员关闭可选依赖。 */
export type BindingPolicy = Record<string, {
  provider: string | null;
  permissionFloor?: ServiceFloor;
  backgroundGrant?: { version: string; methods: string[] };
}>;
export type ServiceLink = {
  id: string; consumer: string; key: string; alias: string; contract: string; version: string; methods: string[];
  optional: boolean; provider?: string | null; background: string[]; issue?: "ambiguous" | "missing" | "incompatible";
  active?: { id: string; key: string; version: string; background: string[] };
  /** 仅运行中的调用方声明；version 是调用方包版本，不能据此修改目标版本的选择或授权。 */
  runtimeOnly?: { version: string };
  status?: "pending" | "failed" | "degraded";
  diagnostic?: LoadFailureRecord;
  previousFailure?: LoadFailureRecord;
  choices: { id: string; key: string; version: string; background: string[] }[];
};
export type ServiceBindings = {
  revision: number; links: ServiceLink[]; pending: boolean;
};

export const extensionErrorCodes = ["EXTENSION_CONTRACT_INVALID", "EXTENSION_CONFIG_INVALID",
  "EXTENSION_WORKER_UNAVAILABLE", "EXTENSION_CALL_CANCELLED", "EXTENSION_CALL_FAILED"] as const;
/** 仅识别模型用途声明。新增授权还需由服务端校验当前宿主契约。 */
export function declaresModels(manifest: Manifest | null | undefined) {
  return manifest?.format === 2 && !!manifest.entry.server && Object.keys(manifest.capabilities?.models ?? {}).length > 0;
}

/** 按当前安装版本解析，不向全局翻译表注册扩展词条。 */
export function extensionText(locales: Manifest["locales"], language: string, key: string, fallback: string) {
  const lookup = (lang: string) => {
    const dict = locales?.[lang];
    return dict && Object.hasOwn(dict, key) ? dict[key] : undefined;
  };
  return lookup(language) || lookup("zh-CN") || fallback;
}

/** 宿主规定的最低平台权限。清单的 access 和 requires 只能在此基础上收窄受众。 */
export const slotDefinitions: Record<Manifest["slots"][number]["at"], { title: string; permissions: readonly string[] }> = {
  "knowledge.detail.tabs": { title: "知识库详情", permissions: ["extension.read", "knowledge.read"] },
  "header.actions": { title: "顶栏", permissions: [] },
  "account.menu": { title: "账号菜单", permissions: [] },
};

/** Account-filtered navigation and operations. Bound pages use only the resource URL. */
export type CatalogItem = Pick<Manifest, "slots" | "operations" | "key" | "groups" | "directory"> & {
  pages: (Manifest["pages"][number] & { resourceType?: string })[];
  features?: Record<string, FeatureState>;
  locales?: Manifest["locales"];
  configScopes?: ConfigScope[];
  /** 仅存在已授权组织贡献时返回，加载模块和调用组织操作都要重新校验。 */
  organizationId?: string;
  id: string;
  generation: string;
  digest: string;
};
/** Artifact metadata without configuration values. */
export type Candidate = { manifest: Manifest; digest: string; contracts?: Contracts };
/** Null counts indicate unavailable or restricted data, never zero impact. */
export type ExtensionImpact = {
  resources: number | null;
  versions: number | null;
  grants: number | null;
  references: number | null;
  referenceLabels?: string[];
  failure?: { code: string; message: string };
};
/** 持久化的资源类型仅用于清理进度；对外诊断使用固定错误码。 */
export const runtimeCleanupErrors = {
  schedule: "EXTENSION_CLEANUP_TASK_PENDING",
  worker: "EXTENSION_CLEANUP_PROCESS_PENDING",
  storage: "EXTENSION_CLEANUP_WRITE_PENDING",
  database: "EXTENSION_CLEANUP_RECORD_FAILED",
} as const;
/** 仅记录未收尾的运行资源；卸载时的 ZIP 清理使用独立状态。时间为 Unix 毫秒。 */
export type RuntimeCleanup = {
  retries: number;
  failure?: keyof typeof runtimeCleanupErrors;
  failedAt?: number;
  nextRetryAt?: number;
};
export type Installation = {
  id: string;
  key: string;
  revision: number;
  configRevision: number;
  desired: string | null;
  running: string | null;
  generation?: string | null;
  canConfigure?: boolean;
  features?: Record<string, FeatureReport>;
  uninstalled: boolean;
  cleanupPending: boolean;
  runtimeCleanup?: RuntimeCleanup;
  failure: LoadFailureRecord | null;
  pendingProvider?: string;
  /** 仅包含生效版本的进程状态，纯前端或未激活的安装不返回。 */
  worker?: "running" | "recovering" | "tripped";
  history: (Candidate & { available: boolean })[];
  bindings: number;
  impact?: ExtensionImpact;
};
/** Startup manifest from the actual host, including deployment-dependent entries. */
export type Builtin = { key: string; configured: boolean; conditional: boolean };
/** Management-only inventory. The snapshot identifies the exact intent being confirmed. */
export type Summary = {
  serviceChanges?: boolean;
  serviceRevision?: number;
  serviceFailures?: string[];
  items: Installation[];
  storage: boolean;
  safe: boolean;
  contractVersion: string;
  builtins: Builtin[];
  hasDirectory: boolean;
  restart: { mode: "automatic" | "manual" | "denied"; bootId: string; snapshot: string; pending: boolean };
};
