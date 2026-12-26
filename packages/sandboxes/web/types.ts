import { currentLanguage, translate } from "@mothership/ui/i18n";
/** Same-origin control-plane API with authenticated session cookies. */
export type Api = <T>(path: string, method?: string, value?: unknown, signal?: AbortSignal) => Promise<T>;
/** Per-workspace CPU cores, MiB of memory and GiB of reserved storage. */
export type Resources = { cpu: number; memoryMb: number; diskGb: number };
/** Safe owner projection remains available after membership removal. */
export type Member = { id: string; name: string; email: string; active: boolean; removedAt: string | null };
/** Effective configuration or a candidate awaiting a confirmed restart. */
export type WorkspaceConfig = Resources & { image: string; expiresAt: string | null };
/** Logical workspace survives replacement of its compute instance. */
export type Workspace = WorkspaceConfig & {
  id: string; memberId: string; member: Member; state: string; persistent: boolean; retained: boolean;
  poolId: string | null; nodeId: string | null; updatedAt: string;
  actions: { edit: boolean; remove: boolean };
  operation: "start" | "stop" | "restart" | "retain" | "delete" | null; pendingConfig: WorkspaceConfig | null; error: string | null; errorCode?: string;
  details?: { params: { reason: string } };
};
/** Keep the public subtype when moving a workspace from a command receipt to a card or drawer. */
export function workspaceFailure(w: Workspace) {
  return { code: w.errorCode, message: w.error, details: w.details };
}
type Allocation = { capacity: Resources; allocated: Resources; reservedDiskGb: number; inventoryComplete: boolean };
/** protected identifies a built-in resource that cannot be deleted; editing remains available. */
type RuntimeResource = { id: string; name: string; mode: "count" | "resources"; protected: boolean; active: boolean; allocatedCount: number; countInventoryComplete: boolean };
/** Platform pool summary with separate count and resource inventory completeness. */
export type Pool = RuntimeResource & {
  tags: string[];
  defaultLeaseSeconds: number; maxLeaseSeconds: number; nodeCount: number; availableNodeCount: number;
  capacityCount: number; resources?: Allocation;
};
/** Safe node projection. The control plane withholds connection credentials. */
export type RuntimeNode = RuntimeResource & Partial<Allocation> & {
  poolId: string; baseUrl: string; workspaceRoot: string; healthy: boolean; maxSandboxes?: number; configurationLocked: boolean;
};
/** Deployment-compatible images, defaults and enabled pools for assignment. */
export type WorkspaceOptions = { defaultPoolId: string; defaultImage: string; images: string[]; defaults: Resources; pools: Pool[] };
/** Native inventory can include instances with no control-plane owner or known limits. */
export type Instance = {
  id: string; instanceId?: string; providerId?: string | null; state: string | null; poolId: string; nodeId: string; expiresAt: string | null;
  workspaceId?: string; organizationId?: string; memberId?: string; member?: Member;
  resources: { [K in keyof Resources]: number | null } | null;
};

export const operationLabels = { get start() { return translate("sandboxes.startingUp"); }, get stop() { return translate("common.stopping"); }, get restart() { return translate("common.restarting"); }, get retain() { return translate("sandboxes.stoppingAndRetaining"); }, get delete() { return translate("sandboxes.removingAndCleaningData"); } };
export const stateLabels: Record<string, string> = { get assigned() { return translate("sandboxes.assigned"); }, get starting() { return translate("sandboxes.starting"); }, get ready() { return translate("common.running"); }, get stopping() { return translate("common.stopping2"); }, get stopped() { return translate("sandboxes.stopped"); }, get failed() { return translate("common.failed"); }, get expired() { return translate("common.expired"); } };
export const workspaceStatusFilters = [
  "all", "assigned", "ready", "stopped", "starting", "stopping", "failed", "retained", "pending", "expired",
] as const;
export type WorkspaceStatusFilter = typeof workspaceStatusFilters[number];
/** Lifecycle progress takes precedence over stale observed state, while allowing pending/transition overlap. */
export function matchesWorkspaceStatus(w: Workspace, filter: WorkspaceStatusFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "pending": return !!w.operation || (!w.retained && !expired(w) && (w.state === "starting" || w.state === "stopping"));
    case "starting": return w.operation === "start" || (!w.operation && !w.retained && !expired(w) && w.state === "starting");
    case "stopping": return w.operation === "stop" || w.operation === "retain" || (!w.operation && !w.retained && !expired(w) && w.state === "stopping");
    case "retained": return !w.operation && w.retained;
    case "expired": return !w.operation && !w.retained && expired(w);
    case "assigned":
    case "ready":
    case "stopped":
    case "failed":
      return !w.operation && !w.retained && !expired(w) && w.state === filter;
  }
}

/** Shared semantic tone aligned with workspaceStatus() precedence. */
export function workspaceStatusTone(w: Workspace): "error" | "info" | "warning" | "success" | "neutral" {
  if (w.error || (!w.operation && !w.retained && !expired(w) && w.state === "failed")) return "error";
  if (matchesWorkspaceStatus(w, "pending")) return "info";
  if (w.retained) return "neutral";
  if (expired(w)) return "warning";
  if (w.state === "ready") return "success";
  return "neutral";
}

/** Prefer the committed operation over the last observed runtime state. */
export function workspaceStatus(w: Workspace) {
  if (w.operation) return operationLabels[w.operation] + (w.error ? translate("sandboxes.retryPending") : "");
  if (w.retained) return translate("common.retained");
  if (expired(w)) return translate("common.expired");
  return stateLabels[w.state] ?? w.state;
}
/** Check logical expiry between worker updates and honor observed native expiry. */
export function expired(w: Workspace) { return w.state === "expired" || (!!w.expiresAt && Date.parse(w.expiresAt) <= Date.now()); }
/** Display an optional wire timestamp in the administrator's local time. */
export function dateText(value: string | null) { return value ? new Date(value).toLocaleString(currentLanguage()) : "—"; }
/** Preserve short custom lease policies as well as the three-year preset. */
export function leaseText(seconds: number) {
  if (seconds === 94608000) return translate("sandboxes.text3Years");
  if (seconds % 86400 === 0) return translate("sandboxes.leaseDays", { count: seconds / 86400 });
  if (seconds % 60 === 0) return translate("sandboxes.leaseMinutes", { count: seconds / 60 });
  return translate("sandboxes.leaseSeconds", { count: seconds });
}
export const modeText = { get count() { return translate("sandboxes.countOvercommitAllowed"); }, get resources() { return translate("sandboxes.resourcesQuotaBased"); } };

/** Describes allocation state without claiming that the DSH application is ready. */
export function instanceStateText(state: string | null) {
  return ({ active:translate("sandboxes.assigned"), creating:translate("sandboxes.creating"), uncertain:translate("sandboxes.creationUnconfirmed"), releasing:translate("sandboxes.reclaiming"), released:translate("sandboxes.released"), expired:translate("common.expired"), failed:translate("common.failed") } as Record<string,string>)[state ?? ""] ?? state ?? translate("common.unknown");
}

/** Give scheduling guidance only for an authoritative admission error. */
export function admissionHelp(error: unknown, pool: Pool | undefined, assigned: boolean) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "NO_ELIGIBLE_NODE") return undefined;
  const scope = translate(assigned ? "sandboxes.originalDataNode" : "sandboxes.nodesInSelectedPool");
  const capacity = translate(pool?.mode === "count" ? "sandboxes.availableInstanceSlots"
    : pool?.mode === "resources" ? "sandboxes.cpuMemoryAndReservedStorageAvailable" : "sandboxes.availableCapacity");
  return translate("sandboxes.admissionChecks", { scope, capacity });
}
