import type { BudgetPeriod, UsageBucket, UsageTotals } from "@mothership/models/contracts";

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
};

/** Native unary Remote carrying author operations on the fixed managed DSH image. */
export const dshPluginAuthorMethod = "mothershipPluginAuthor/invoke";

/** Native RPC that waits for the user to confirm or cancel the OS folder chooser. */
export const dshDirectoryPickerPath = "/api/directoryPicker/pick";

/** Exact native unary adapter for managed package changes and their receipts. */
export const dshPluginInstallMethod = "mothershipPluginInstall/invoke";

/** Browser-only identity probe; no runtime or upstream credentials are returned. */
export const dshWorkbenchConnectionPath = "/api/v1/workbench/connection";
/** The selected public brand is read from the browser gateway, never from sandbox credentials. */
export const dshWorkbenchAppearancePath = "/api/v1/workbench/appearance";
/** Restarts only the native DSH process in the member's current sandbox. */
export const dshWorkbenchRestartPath = "/api/v1/workbench/restart";
/** Requests an explicit control-plane handoff from independently mounted DSH panels. */
export const dshWorkbenchReconnectEvent = "mothership:workbench-reconnect";
/** Public handoff hints live only in the current workspace tab; they never authorize a request. */
export const dshWorkbenchContextKey = "mothership:workbench-context";

/** Public target hints are checked again against the authenticated control-plane account. */
export type WorkbenchReconnect = { workspaceId: string; organizationId: string; userId: string; originId?: string; returnTo: string };

/** Accepts public navigation hints only for the workspace hosting the current browser page. */
export function readWorkbenchContext(value: unknown, hostLabel: string): Omit<WorkbenchReconnect, "returnTo"> | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  const { workspaceId, organizationId, userId, originId } = row;
  if (typeof workspaceId !== "string" || !uuid.test(workspaceId) ||
      typeof organizationId !== "string" || !uuid.test(organizationId) ||
      typeof userId !== "string" || !uuid.test(userId)) return null;
  if (originId === undefined) return hostLabel === workspaceId ? { workspaceId, organizationId, userId } : null;
  return typeof originId === "string" && uuid.test(originId) && hostLabel === "l-" + originId
    ? { workspaceId, organizationId, userId, originId } : null;
}

/** Restricts a post-handoff destination to native content on the same workspace origin. */
export function workbenchReturnPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096 || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u0020]/.test(value)) return "/";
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
  const workspaceId = params.get("reconnect"), organizationId = params.get("organization"), userId = params.get("account");
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  if (!workspaceId || !organizationId || !userId || ![workspaceId, organizationId, userId].every(value => uuid.test(value))) return null;
  const originId = params.get("origin");
  if (originId !== null && !uuid.test(originId)) return null;
  return { workspaceId, organizationId, userId, ...(originId ? { originId } : {}),
    returnTo: workbenchReturnPath(params.get("returnTo")) };
}

/** Navigates through the console so its host-only login cookie can authorize a fresh workbench ticket. */
export function workbenchReconnectUrl(consoleUrl: string, context: Omit<WorkbenchReconnect, "returnTo"> | null, returnTo: string): string {
  const url = new URL("/workbench", consoleUrl);
  if (context) {
    url.search = new URLSearchParams({ reconnect: context.workspaceId, organization: context.organizationId,
      account: context.userId, ...(context.originId ? { origin: context.originId } : {}), returnTo: workbenchReturnPath(returnTo) }).toString();
  }
  return url.href;
}

/** Member update command on the authenticated DSH browser origin. */
export const dshWorkbenchUpdatePath = "/api/v1/workbench/dsh-update";

/** Byte identity and compatibility checks for the deployment's complete extension bundle. */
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

/** Most recent operation reported by the container relay. */
export type DshUpdateOperation = {
  requestId: string;
  targetSha256: string;
  phase: "preparing" | "restarting" | "ready" | "failed";
  errorCode: string | null;
};

/** Member-visible DSH state, independent of the sandbox lifecycle. */
export type DshUpdateStatus = {
  workspaceId: string;
  instanceId: string;
  capability: "supported" | "legacy";
  dsh: "ready" | "starting" | "failed";
  runningSha256: string | null;
  selectedSha256: string | null;
  recommendedSha256: string;
  compatible: boolean;
  operation: DshUpdateOperation | null;
  recoveryAllowed: boolean;
};
