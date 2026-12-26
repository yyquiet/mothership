import type { BudgetPeriod, UsageBucket, UsageTotals } from "@mothership/models/contracts";

export {
  readDshWorkbenchVisualTheme, readDshWorkbenchVisualTheme as readDshWorkbenchTheme,
  type DshWorkbenchVisualTheme, type DshWorkbenchVisualTheme as DshWorkbenchTheme,
} from "./visual-theme";

/** Browser routes reserved by the authenticated workbench gateway. */
export const dshResourceViewerPath = "/api/v1/workbench/resources";

/** Both generations stay reserved at the gateway, even when a path separator is escaped. */
export function isWorkbenchApiPath(pathname: string): boolean {
  const reserved = /^\/(?:api\/v1\/workbench|_mothership)(?:\/|$)/i;
  if (reserved.test(pathname)) return true;
  try { return reserved.test(decodeURIComponent(pathname)); }
  catch { return false; }
}

/** Binds browser mutations to the exact account, membership, workspace and running instance. */
export const dshResourceBindingHeader = "X-Mothership-Resource-Binding";

/** Opt in to generic MCP rows and the extension form; older clients cannot validate these shapes. */
export const dshExtensionResourcesHeader = "X-Mothership-Extension-Resources";

/** Personal ordinary-preset loading preference; an absent record means enabled at revision zero. */
export type DshResourcePreference = { enabled: boolean; revision: number };

/** Personal usage can read a full report twice when the billing cycle changes mid-request. */
export const dshUsageRequestTimeoutMs = 120_000;

/** Public identity bound to this browser's workbench handoff, independent of resource availability. */
export type DshWorkbenchLabel = { source: "cloud" | "local"; name: string };
export type DshWorkbenchAccount = { name: string; email: string; organizationName: string; workbench?: DshWorkbenchLabel };

/** A version the current workbench is authorized to open. */
export type DshResourceVersion = { versionId: string; number: number; name: string; current: boolean };

/** One authorized resource, with its current version or latest available historical version selected. */
export type DshResourceSummary = DshResourceVersion & {
  id: string;
  kind: "model" | "skill" | "mcp" | "knowledge" | "extensionResource" | "agent";
  key: string;
  description: string;
  access: "direct" | "agent";
  versions: DshResourceVersion[];
  contextWindow?: number;
  supportsTools?: boolean;
  supportsImages?: boolean;
  toolCount?: number;
  skillCount?: number;
  mcpCount?: number;
  knowledgeCount?: number;
  extensionResourceCount?: number;
  extensionTitle?: string;
  preference?: DshResourcePreference;
  usedByAgents?: { id: string; versionId: string; name: string; number: number }[];
};

/** Workbench-scoped catalog and the maximum display lease granted by this response. */
export type DshResourceCatalog = {
  context: { workspaceId: string; organizationId: string; organizationName: string; accountName: string; binding?: string };
  leaseMs: 30000;
  updatedAt: string;
  resources: DshResourceSummary[];
  unavailableKinds?: ("knowledge" | "agent" | "extensionResource")[];
};

/** Read-only resource content projected from the selected, currently authorized version. */
export type DshResourceDetail = {
  resource: DshResourceSummary;
  version: DshResourceVersion;
  model?: {
    alias: string;
    contextWindow: number;
    supportsTools?: boolean;
    supportsImages?: boolean;
    inputCostPerMillion?: number;
    outputCostPerMillion?: number;
  };
  files?: { path: string; size: number }[];
  tools?: { name: string; description?: string; inputSchema: Record<string, unknown> }[];
  extensionInputs?: Record<string, string>;
  instructions?: string;
  dependencies?: { id: string; kind: "skill" | "mcp" | "knowledge" | "extensionResource"; name: string; versionId: string; number: number }[];
};

/** Plain text decoded from the original Skill bytes, or a reason the file cannot be previewed. */
export type DshSkillPreview = { path: string; size: number; text: string | null; reason?: "binary" | "too-large" };

/** Aggregate rows project usage fields without the account email field. */
type DshUsageBucket = Omit<UsageBucket, "email">;

/** Quota and usage for the signed-in platform account, across its organizations. */
export type DshPersonalUsage = {
  quota: null | {
    budget: number;
    configuredBudget: number | null;
    used: number;
    remaining: number;
    paused: boolean;
    resetCount: number;
    nextResetAt: string;
    syncError: string | null;
  };
  period: BudgetPeriod;
  report: null | {
    from: string;
    to: string;
    updatedAt: string;
    totals: UsageTotals;
    models: DshUsageBucket[];
    organizations: DshUsageBucket[];
  };
  errors: { quota?: string; report?: string };
  errorCodes?: { quota?: string; report?: string };
};

/** Only project codes for the matching failed section. Older model services and runtime packages omit them. */
export const dshUsageReasons = {
  quota: "MODEL_PERSONAL_QUOTA_UNAVAILABLE",
  report: "MODEL_PERSONAL_REPORT_UNAVAILABLE",
} as const;

/** Share the same public projection between the gateway DTO and independently upgraded Clients. */
export function dshUsageFailures(usage: Pick<DshPersonalUsage, "quota" | "report" | "errorCodes">) {
  const { quota, report, errorCodes } = usage;
  const codes = {
    ...(!quota && errorCodes?.quota === dshUsageReasons.quota && { quota: dshUsageReasons.quota }),
    ...(!report && errorCodes?.report === dshUsageReasons.report && { report: dshUsageReasons.report }),
  };
  // Keep the old public string fields, never arbitrary upstream diagnostics.
  return {
    errors: {
      ...(!quota && { quota: "个人额度暂时不可用，请稍后重试。" }),
      ...(!report && { report: "个人用量暂时不可用，请稍后重试。" }),
    },
    ...(Object.keys(codes).length > 0 && { errorCodes: codes }),
  };
}

/** Native unary Remote carrying author operations on the fixed managed DSH image. */
export const dshPluginAuthorMethod = "mothershipPluginAuthor/invoke";

/** 桌面与云端共用的受管导出 RPC，浏览器须绑定当前工作台实例。 */
export const dshAppExportMethod = "mothershipAppExport/invoke";

/** Native RPC that waits for the user to confirm or cancel the OS folder chooser. */
export const dshDirectoryPickerPath = "/api/directoryPicker/pick";

/** Exact native unary adapter for managed package changes and their receipts. */
export const dshPluginInstallMethod = "mothershipPluginInstall/invoke";

/** Browser-only identity probe; no runtime or upstream credentials are returned. */
export const dshWorkbenchConnectionPath = "/api/v1/workbench/connection";
/** The selected public brand is read from the browser gateway, never from sandbox credentials. */
export const dshWorkbenchAppearancePath = "/api/v1/workbench/appearance";
// Existing local launchers forward the query string, but filter new custom headers.
export const dshManagedAppearancePath = dshWorkbenchAppearancePath + "?visualTheme=1";
/** Restarts only the native DSH process in the member's current sandbox. */
export const dshWorkbenchRestartPath = "/api/v1/workbench/restart";
/** Requests an explicit control-plane handoff from independently mounted DSH panels. */
export const dshWorkbenchReconnectEvent = "mothership:workbench-reconnect";
/** Public handoff hints live only in the current workspace tab; they never authorize a request. */
export const dshWorkbenchContextKey = "mothership:workbench-context";

/** Public target hints are checked again against the authenticated control-plane account. */
export type WorkbenchReconnect = { workspaceId: string; organizationId: string; userId: string; originId?: string; mode?: "relay" | "local"; returnTo: string };

function readTarget(row: Record<string, unknown>): Omit<WorkbenchReconnect, "returnTo"> | null {
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  const { workspaceId, organizationId, userId, originId, mode } = row;
  if (typeof workspaceId !== "string" || !uuid.test(workspaceId) ||
      typeof organizationId !== "string" || !uuid.test(organizationId) ||
      typeof userId !== "string" || !uuid.test(userId)) return null;
  if (originId !== undefined && (typeof originId !== "string" || !uuid.test(originId))) return null;
  // Older clients only supported relay. Never downgrade an invalid or incomplete direct target.
  if (mode !== undefined && mode !== "relay" && mode !== "local" || mode === "local" && !originId) return null;
  return { workspaceId, organizationId, userId, ...(originId ? { originId } : {}), ...(mode ? { mode } : {}) };
}

/** Accepts public navigation hints only for the workspace hosting the current browser page. */
export function readWorkbenchContext(value: unknown, hostLabel: string): Omit<WorkbenchReconnect, "returnTo"> | null {
  if (!value || typeof value !== "object") return null;
  const target = readTarget(value as Record<string, unknown>);
  return target && hostLabel === (target.originId ? "l-" + target.originId : target.workspaceId) ? target : null;
}

/** Restricts a post-handoff destination to native content on the same workspace origin. */
export function workbenchReturnPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096 || !value.startsWith("/") || value.startsWith("//") || /[\\\0-\u0020]/.test(value)) return "/";
  try {
    const url = new URL(value, "https://workbench.invalid");
    if (url.origin !== "https://workbench.invalid" || url.pathname.startsWith("//") ||
      isWorkbenchApiPath(url.pathname) || /^\/(?:_handoff|__mothership)(?:\/|$)/i.test(decodeURIComponent(url.pathname)) ||
      url.searchParams.has("token")) return "/";
    return url.pathname + url.search + url.hash;
  } catch { return "/"; }
}

/** Reads navigation hints without treating them as authorization or changing the active account. */
export function readWorkbenchReconnect(search: string): WorkbenchReconnect | null {
  const params = new URLSearchParams(search);
  if (["reconnect", "organization", "account", "origin", "mode", "returnTo"].some(key => params.getAll(key).length > 1)) return null;
  const target = readTarget({ workspaceId: params.get("reconnect"), organizationId: params.get("organization"),
    userId: params.get("account"), originId: params.get("origin") ?? undefined, mode: params.get("mode") ?? undefined });
  return target && { ...target, returnTo: workbenchReturnPath(params.get("returnTo")) };
}

/** Navigates through the console so its host-only login cookie can authorize a fresh workbench ticket. */
export function workbenchReconnectUrl(consoleUrl: string, context: Omit<WorkbenchReconnect, "returnTo"> | null, returnTo: string): string {
  const url = new URL("/workbench", consoleUrl);
  if (context) {
    url.search = new URLSearchParams({ reconnect: context.workspaceId, organization: context.organizationId,
      account: context.userId, ...(context.originId ? { origin: context.originId } : {}),
      ...(context.mode ? { mode: context.mode } : {}), returnTo: workbenchReturnPath(returnTo) }).toString();
  }
  return url.href;
}

/** Member update command on the authenticated DSH browser origin. */
export const dshWorkbenchUpdatePath = "/api/v1/workbench/dsh-update";

/** Byte identity and compatibility checks for the deployment's complete cloud runtime bundle. */
export type DshReleaseDescriptor = {
  format: 1;
  sha256: string;
  bytes: number;
  bootstrapApi: number;
  dshVersion: string;
};

/** A confirmation bound to the exact instance and the two digests shown in the UI. */
export type DshUpdateRequest = {
  requestId: string;
  expectedInstanceId: string;
  expectedRunningSha256: string | null;
  expectedRecommendedSha256: string;
};

/** Most recent operation reported by Bootstrap. A successful rollback retains the original failure code. */
export type DshUpdateOperation = {
  requestId: string;
  targetSha256: string;
  phase: "preparing" | "restarting" | "rollingBack" | "ready" | "rolledBack" | "failed";
  errorCode: string | null;
};

/** Recovery and subsequent updates must wait for a running rollback to finish. */
export function dshUpdateInProgress(phase: DshUpdateOperation["phase"] | undefined) {
  return phase === "preparing" || phase === "restarting" || phase === "rollingBack";
}

/** Member-visible DSH state, independent of the sandbox lifecycle. */
export type DshUpdateStatus = {
  workspaceId: string;
  instanceId: string;
  dsh: "ready" | "starting" | "failed";
  runningSha256: string | null;
  selectedSha256: string | null;
  recommendedSha256: string;
  compatible: boolean;
  operation: DshUpdateOperation | null;
  /** The current runtime may fail independently of its most recent update receipt. */
  lastError: string | null;
  recoveryAllowed: boolean;
};

/** Both confirmation surfaces describe the interruption before sending the same command. */
export const dshUpdateWarning = "切换运行包时连接会短暂断开，正在运行的任务可能中断。工作台文件和已安装的开发工具会保留。";

/** Both clients compare full digests and wait for any previous operation to finish. */
export function dshUpdateAvailable(status: DshUpdateStatus | null | undefined): status is DshUpdateStatus & { runningSha256: string } {
  return !!status && status.compatible && status.dsh === "ready" && !!status.runningSha256 &&
    status.runningSha256 !== status.recommendedSha256 && !dshUpdateInProgress(status.operation?.phase);
}

const updateDescriptions = {
  runtimeReleaseTooOld: "平台提供的运行包版本过旧或发布序号重复，请联系管理员重新发布。",
  runtimeUpgradeLauncher: "当前工作台底座与运行包不兼容。请在「我的工作台」打开「管理」，在原电脑依次执行停止和启动命令，升级启动器。",
  runtimeIncompatibleRuntime: "当前工作台底座与运行包不兼容，请联系管理员检查底座。",
  runtimeDownloadFailed: "运行包下载失败",
  runtimeIntegrityFailed: "运行包校验失败",
  runtimeRollbackFailed: "运行包回退失败",
  runtimeStopFailed: "无法停止原工作台进程",
  runtimeInterrupted: "更新已中断，工作台未恢复",
  runtimeReleaseChanged: "推荐运行包已变化，请重新检查",
  runtimeIncompatibleBase: "工作台底座与运行包不兼容，请联系管理员检查底座",
  runtimeStartFailed: "DSH 启动失败",
  runtimeRolledBack: "更新未完成，已回退到上一个运行包。当前工作台仍可使用。",
  runtimeInterruptedReady: "更新已中断，当前工作台仍可使用。",
  runtimeFailedReady: "更新未完成，当前工作台仍可使用。",
};

/** Describe the observed result, including a successful fallback after an unsuccessful update. */
export function dshUpdateOutcomeKey(status: DshUpdateStatus, source: "cloud" | "local" = "cloud"): keyof typeof updateDescriptions | undefined {
  if (source === "local" && !status.compatible && status.lastError === "RELEASE_CHANGED")
    return "runtimeReleaseTooOld";
  if (source === "local" && (!status.compatible || (status.dsh === "failed" && status.lastError === "INCOMPATIBLE_BASE")))
    return "runtimeUpgradeLauncher";
  if (!status.compatible) return "runtimeIncompatibleRuntime";
  const { phase, errorCode } = status.operation ?? {};
  if (dshUpdateInProgress(phase)) return;
  if (status.dsh === "failed") {
    switch (status.lastError ?? errorCode) {
      case "DOWNLOAD_FAILED": return "runtimeDownloadFailed";
      case "INTEGRITY_FAILED": return "runtimeIntegrityFailed";
      case "ROLLBACK_FAILED": return "runtimeRollbackFailed";
      case "STOP_FAILED": return "runtimeStopFailed";
      case "INTERRUPTED": return "runtimeInterrupted";
      case "RELEASE_CHANGED": return "runtimeReleaseChanged";
      case "INCOMPATIBLE_BASE": return "runtimeIncompatibleBase";
      default: return "runtimeStartFailed";
    }
  }
  if (status.dsh !== "ready") return;
  if (phase === "rolledBack") return "runtimeRolledBack";
  if (phase === "failed") return errorCode === "INTERRUPTED"
    ? "runtimeInterruptedReady" : "runtimeFailedReady";
}

/** The native DSH surface keeps its existing descriptions. */
export function dshUpdateOutcome(status: DshUpdateStatus, source: "cloud" | "local" = "cloud"): string | undefined {
  const key = dshUpdateOutcomeKey(status, source);
  return key && updateDescriptions[key];
}
