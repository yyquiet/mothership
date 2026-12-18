/** Browser-safe model gateway configuration; credentials are accepted only in write requests. */
export interface GatewayModelConfig {
  protocol: "openai" | "anthropic";
  baseURL: string;
  model: string;
  contextWindow: number;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  cacheReadCostPerMillion?: number;
  cacheWriteCostPerMillion?: number;
  supportsTools: boolean;
  supportsImages: boolean;
}

/** A platform model with separate candidate verification and enabled configuration revisions. */
export interface GatewayModel {
  id: string;
  name: string;
  alias: string;
  config: GatewayModelConfig;
  hasApiKey: boolean;
  enabled: boolean;
  organizationIds: string[] | null;
  userIds: string[];
  extensionIds?: string[];
  grantRevision: number;
  revision: number;
  activeRevision: number | null;
  testStatus: "untested" | "verified" | "failed";
  testedAt: string | null;
  lastError: string | null;
  testResult: ModelTestResult | null;
}

/** Connection tests report each executed capability separately, without leaking upstream errors. */
export interface ModelTestResult {
  ok: boolean;
  /** Additional cleanup failure when a probe already failed. Older clients still see the primary check. */
  cleanupFailure?: { code: "MODEL_TEST_CLEANUP_FAILED"; message: string };
  checks: { id: "connection" | "completion" | "stream" | "usage" | "tools" | "toolResult"; status: "passed" | "failed" | "skipped"; message?: string;
    code?: string; details?: { params: { upstreamStatus: number } } }[];
  testedAt: string;
}

/** A safe organizational identity used by scope and reporting controls. */
export interface OrganizationOption { id: string; name: string; active: boolean }

/** 重装复用安装 ID；授权与预算确认必须使用打开表单时的安装修订。已授权但当前版本不声明 models 时 installed 为 false。 */
export interface ExtensionOption { id: string; key: string; installationRevision: number; installed: boolean; active: boolean }
export interface ExtensionQuota extends ExtensionOption {
  revision: number; budget: number; paused: boolean; used: number; remaining: number; nextResetAt: string;
}

/** A natural-month budget window; end and nextResetAt are exclusive ISO instants. */
export interface BudgetPeriod { start: string; end: string; nextResetAt: string; timeZone: "Asia/Shanghai" }

/** A quota resource belongs to one platform account, across every organization and credential. */
export interface QuotaAccount {
  id: string;
  accountId: string;
  name: string;
  email: string;
  organizations: OrganizationOption[];
  budget: number;
  configuredBudget: number | null;
  used: number;
  spent: number;
  remaining: number;
  paused: boolean;
  resetCount: number;
  resetAt: string | null;
  nextResetAt: string;
  syncError: string | null;
}

/** Shared budget accounting based on the gateway counter and the account's reset baseline. */
export type QuotaAllowance = Omit<QuotaAccount, "spent">;

/** Default budget is inherited only by accounts without an explicit configuredBudget. */
export interface GatewaySettings { id: string; defaultBudget: number }

/** Settled amounts retain LiteLLM numeric values and display as RMB 1:1; pending counts disclose incomplete settlement. */
export interface UsageTotals { spend: number; inputTokens: number; outputTokens: number; requests: number; pending: number }

/** One organization, model or platform account bucket in an aggregate report. */
export interface UsageBucket extends UsageTotals { id: string; name: string; email?: string }

/** One query's totals and all grouping views share the same authenticated date/filter scope. */
export interface UsageReport {
  from: string;
  to: string;
  updatedAt: string;
  totals: UsageTotals;
  organizations: UsageBucket[];
  models: UsageBucket[];
  accounts: UsageBucket[];
  extensions?: UsageBucket[];
}

/** Personally scoped accounting preserves partial failures and the current shared budget period. */
export interface PersonalModelUsage {
  quota: QuotaAllowance | null;
  period: BudgetPeriod;
  report: UsageReport | null;
  errors: { quota?: string; report?: string };
  errorCodes?: { quota?: string; report?: string };
}

/** Public model capabilities omit provider routing, configuration and all credentials. */
export interface WorkspaceModel {
  id: string;
  versionId: string;
  revision: number;
  name: string;
  alias: string;
  contextWindow: number;
  supportsTools?: boolean;
  supportsImages?: boolean;
  inputCostPerMillion?: number;
  outputCostPerMillion?: number;
}

/** Input accepted when creating a model; API keys never appear in GatewayModel responses. */
export interface CreateGatewayModel {
  name: string;
  alias: string;
  config: GatewayModelConfig;
  apiKey: string;
  organizationIds?: string[] | null;
  userIds?: string[];
}

/** Candidate verification includes the capabilities declared by this configuration. */
export function isModelTestVerified(config: GatewayModelConfig, result: ModelTestResult | null): boolean {
  const required = ["connection", "completion", "stream", "usage", ...(config.supportsTools ? ["tools", "toolResult"] : [])];
  return result?.ok === true && !result.cleanupFailure && Array.isArray(result.checks) &&
    required.every(id => result.checks.some(check => check?.id === id && check.status === "passed"));
}
