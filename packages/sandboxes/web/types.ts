/** Same-origin control-plane API with authenticated session cookies. */
export type Api = <T>(path: string, method?: string, value?: unknown) => Promise<T>;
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
  operation: "start" | "stop" | "restart" | "retain" | "delete" | null; pendingConfig: WorkspaceConfig | null; error: string | null;
};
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

export const operationLabels = { start: "正在启动", stop: "正在停止", restart: "正在重启", retain: "正在停止并保留", delete: "正在移除并清理数据" };
export const stateLabels: Record<string, string> = { assigned: "已分配", starting: "启动中", ready: "运行中", stopping: "停止中", stopped: "已停止", failed: "失败", expired: "已到期" };
/** Prefer the committed operation over the last observed runtime state. */
export function workspaceStatus(w: Workspace) {
  if (w.operation) return operationLabels[w.operation] + (w.error ? " · 待重试" : "");
  if (w.retained) return "已保留";
  if (expired(w)) return "已到期";
  return stateLabels[w.state] ?? w.state;
}
/** Check logical expiry between worker updates and honor observed native expiry. */
export function expired(w: Workspace) { return w.state === "expired" || (!!w.expiresAt && Date.parse(w.expiresAt) <= Date.now()); }
/** Display an optional wire timestamp in the administrator's local time. */
export function dateText(value: string | null) { return value ? new Date(value).toLocaleString() : "—"; }
/** Preserve short custom lease policies as well as the three-year preset. */
export function leaseText(seconds: number) {
  if (seconds === 94608000) return "3 年";
  if (seconds % 86400 === 0) return seconds / 86400 + " 天";
  if (seconds % 60 === 0) return seconds / 60 + " 分钟";
  return seconds + " 秒";
}
export const modeText = { count: "数量模式 · 支持超卖", resources: "资源模式 · 按配额分配" };

/** Describes allocation state without claiming that the DSH application is ready. */
export function instanceStateText(state: string | null) {
  return ({ active:"已分配", creating:"创建中", uncertain:"创建待确认", releasing:"回收中", released:"已释放", expired:"已到期", failed:"失败" } as Record<string,string>)[state ?? ""] ?? state ?? "未知";
}

/** Give scheduling guidance only for an authoritative admission error. */
export function admissionHelp(error: unknown, pool: Pool | undefined, assigned: boolean) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "NO_ELIGIBLE_NODE") return undefined;
  const scope = assigned ? "原数据节点" : "所选资源池中的节点";
  const capacity = pool?.mode === "count" ? "可用实例名额" : pool?.mode === "resources" ? "同一节点可用的 CPU、内存及存储预留" : "可用容量";
  return "请核对" + scope + "的连接、调度状态与清单完整性，并检查" + capacity + "。";
}
