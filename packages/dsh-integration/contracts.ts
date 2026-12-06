import type { BudgetPeriod, UsageBucket, UsageTotals } from "@mothership/models/contracts";

/** Browser routes reserved by the authenticated workbench gateway. */
export const dshResourceViewerPath = "/_mothership/resources";

/** Binds browser mutations to the exact account, membership, workspace and running instance. */
export const dshResourceBindingHeader = "X-Mothership-Resource-Binding";

/** Personal ordinary-preset loading preference; an absent record means enabled at revision zero. */
export type DshResourcePreference = { enabled: boolean; revision: number };

/** Personal usage can read a full report twice when the billing cycle changes mid-request. */
export const dshUsageRequestTimeoutMs = 120_000;

/** Public identity bound to this browser's workbench handoff, independent of resource availability. */
export type DshWorkbenchAccount = { name: string; email: string; organizationName: string };

/** A version the current workbench is authorized to open. */
export type DshResourceVersion = { versionId: string; number: number; name: string; current: boolean };

/** One authorized resource, with its current version or latest available historical version selected. */
export type DshResourceSummary = DshResourceVersion & {
  id: string;
  kind: "model" | "skill" | "mcp" | "knowledge" | "agent";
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
  preference?: DshResourcePreference;
  usedByAgents?: { id: string; versionId: string; name: string; number: number }[];
};

/** Workbench-scoped catalog and the maximum display lease granted by this response. */
export type DshResourceCatalog = {
  context: { workspaceId: string; organizationId: string; organizationName: string; accountName: string; binding?: string };
  leaseMs: 30000;
  updatedAt: string;
  resources: DshResourceSummary[];
  unavailableKinds?: ("knowledge" | "agent")[];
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
  instructions?: string;
  dependencies?: { id: string; kind: "skill" | "mcp" | "knowledge"; name: string; versionId: string; number: number }[];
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

/** Exact native unary adapter for managed package changes and their receipts. */
export const dshPluginInstallMethod = "mothershipPluginInstall/invoke";
