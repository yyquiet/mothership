import { can } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import { ClusterError, type Allocation } from "../adapters/cluster";
import { createWorkspaceRepository, type createRuntimeLock, type Workspaces } from "../repositories/workspaces";
import type { RuntimeService } from "./runtime";
import { WorkspaceError, type SandboxDependencies, type Workspace } from "../types";
import { cleanupWorkspace } from "./workspace-cleanup";

export interface WorkspaceInput {
  poolId?: string;
  image?: string;
  cpu?: number;
  memoryMb?: number;
  diskGb?: number;
  expiresAt?: string;
  startNow?: boolean;
}
type Operation = NonNullable<Workspace["operation"]>;
const invalidStorage = "工作台持久化配置不完整，请检查数据节点配置。";
const withdrawnImage = "此镜像已从可信目录撤下，请管理员选择可用镜像后再启动。";
const conflict = (message: string, code: NonNullable<WorkspaceError["code"]>): never => {
  throw new WorkspaceError(409, message, code);
};
const safeError = (error: unknown) =>
  error instanceof WorkspaceError ? error.message : "运行服务未确认操作结果，可重试。";
function cleanupCode(code: unknown) {
  if (code === "SANDBOX_CLEANUP_PENDING" || code === "SANDBOX_CLEANUP_CONFIG_CHANGED" ||
      code === "SANDBOX_CLEANUP_NODE_CHANGED" || code === "SANDBOX_STORAGE_CHANGED" ||
      code === "SANDBOX_RUNTIME_REQUEST_FAILED") return code;
}
function rejectedCreate(error: ClusterError) {
  switch (error.rejection) {
    case "NO_SLOT": return new WorkspaceError(409, "原数据节点没有空闲实例名额。", "NO_ELIGIBLE_NODE", { reason: "NODE_SLOTS" });
    case "NO_RESOURCES": return new WorkspaceError(409, "原数据节点的可用资源不足。", "NO_ELIGIBLE_NODE", { reason: "NODE_RESOURCES" });
    case "NO_CAPACITY": return new WorkspaceError(409, "原数据节点当前无法接纳此配置。", "NO_ELIGIBLE_NODE", { reason: "NODE" });
    case "IMAGE_PULL": return new WorkspaceError(502, "运行节点无法拉取镜像。", "SANDBOX_IMAGE_PULL_FAILED");
    case "START_FAILED": return new WorkspaceError(502, "运行节点未能启动沙盒。", "SANDBOX_START_FAILED");
    default: return new WorkspaceError(error.status, "运行节点拒绝了创建，请检查容量与镜像后重试。", "SANDBOX_CREATE_REJECTED");
  }
}
function operationFailure(error: unknown) {
  const code = error instanceof WorkspaceError && error.code ? error.code :
    error instanceof ClusterError ? "SANDBOX_RUNTIME_REQUEST_FAILED" : "SANDBOX_OPERATION_FAILED";
  const reason = error instanceof WorkspaceError ? error.params?.reason : undefined;
  return {
    errorCode: code,
    ...(code === "NO_ELIGIBLE_NODE" && reason && ["NODE", "POOL", "NODE_STORAGE", "NODE_COMPUTE", "NODE_SLOTS", "NODE_RESOURCES"].includes(reason)
      ? { details: { params: { reason } } } : {}),
  };
}
const lease = (until: Date) => Math.ceil((until.getTime() - Date.now()) / 1000);
/** Configuration staged for the replacement remains separate from the last confirmed running configuration. */
const desired = (w: Workspace) =>
  w.pendingConfig ? { ...w, ...w.pendingConfig, expiresAt: new Date(w.pendingConfig.expiresAt) } : w;
const expiry = (w: Workspace) => {
  if (!w.nativeExpiresAt) return w.expiresAt;
  return !w.expiresAt || w.nativeExpiresAt < w.expiresAt ? w.nativeExpiresAt : w.expiresAt;
};

/** Current confirmed instance and its earliest effective lease deadline. */
export const liveTarget = (row: Workspace) => {
  const until = expiry(row);
  return !row.operation &&
    !row.retained &&
    row.state === "ready" &&
    row.instanceId &&
    row.providerId &&
    until &&
    until > new Date()
    ? { instanceId: row.instanceId, providerId: row.providerId, memberId: row.memberId, expiresAt: until }
    : null;
};

/** Native cutoffs and previously confirmed early expiry remain binding across ordinary stops. */
function expired(w: Workspace) {
  const until = expiry(w);
  return w.state === "expired" || (!!until && until <= new Date());
}
/** Only an explicit renewal staged by an administrator can replace a previously expired native allocation. */
function launchDeadline(w: Workspace) {
  return w.pendingConfig?.renewLease ? new Date(w.pendingConfig.expiresAt) : expiry(desired(w));
}
function launchExpired(w: Workspace) {
  const until = launchDeadline(w);
  return (!w.pendingConfig?.renewLease && w.state === "expired") || (!!until && until <= new Date());
}
/** Keeps the internal renewal decision out of the public configuration DTO and workspace columns. */
function publicPending(w: Workspace) {
  if (!w.pendingConfig) return null;
  const { renewLease: _, ...config } = w.pendingConfig;
  return config;
}

/** Storage identity must be complete before addressing the original node. */
export const pinnedStorage = (w: Workspace) => !!(w.persistent && w.poolId && w.nodeId && w.nodeRoot && w.nodeTarget);
/** These state flags describe a new admin command; route authorization and remote validation still apply. */
function actions(w: Workspace, memberActive: boolean, images: readonly string[]) {
  const failedLaunch = !!w.error && !w.instanceId && (w.operation === "start" || w.operation === "restart");
  const withdrawnReplacement = w.state === "ready" && w.operation === "restart" && !!w.error && !images.includes(desired(w).image);
  return {
    edit: pinnedStorage(w) && memberActive && !w.createPending && (!w.operation || failedLaunch || withdrawnReplacement),
    remove: pinnedStorage(w) && !w.createPending && (!w.operation || (!!w.error && w.operation !== "delete")),
  };
}

/** Owns organization-scoped access, durable operation intents and remote lifecycle reconciliation. */
export function createWorkspaceService(
  deps: Omit<SandboxDependencies, "db">,
  repo: Workspaces,
  runtime: RuntimeService,
  exclusive: ReturnType<typeof createRuntimeLock>,
) {
  const { identity, cluster } = deps;
  // The legacy error column remains plain text. Keep only public fields for recent revisions
  // so a polling read can show the same reason as the worker or command that wrote it.
  const failures = new Map<string, { revision: number; failure: ReturnType<typeof operationFailure> }>();
  function rememberFailure(row: Workspace, failure: ReturnType<typeof operationFailure>) {
    failures.delete(row.id);
    if (failures.size >= 1024) failures.delete(failures.keys().next().value!);
    failures.set(row.id, { revision: row.revision, failure });
  }
  function visibleFailure(w: Workspace) {
    if (!w.error) return {};
    const recent = failures.get(w.id);
    if (recent?.revision === w.revision) return recent.failure;
    const stored = w.operation === "delete" ? cleanupCode(w.cleanup?.failureCode) : undefined;
    if (stored) return { errorCode: stored };
    if (!pinnedStorage(w)) return { errorCode: "SANDBOX_STORAGE_INVALID" };
    if ((w.operation === "start" || w.operation === "restart") && !runtime.images.includes(desired(w).image))
      return { errorCode: "SANDBOX_IMAGE_WITHDRAWN" };
    return { errorCode: "SANDBOX_OPERATION_FAILED" };
  }
  function requireRuntime() {
    if (deps.runtimeAvailable === false) conflict("平台未配置云端工作台运行包，请联系管理员。", "SANDBOX_RUNTIME_MISSING");
  }
  function trustImage(w: Workspace) {
    requireRuntime();
    if (!runtime.images.includes(desired(w).image)) conflict(withdrawnImage, "SANDBOX_IMAGE_WITHDRAWN");
  }
  /** Keep proof across remote success and a lost local commit; the conditional DELETE can be replayed. */
  async function forgetReleased(w: Workspace) {
    if (!w.releasedHistory) return w;
    await cluster.forgetReleased(w.releasedHistory);
    return repo.update(w, { releasedHistory: null });
  }
  async function recordRelease(w: Workspace, a: Allocation) {
    if (!pinnedStorage(w) || !w.instanceId || !w.providerId || w.providerId !== a.providerId || w.nodeId !== a.nodeId || w.poolId !== a.poolId)
      return conflict("释放回执与原实例不一致，需要运维核实。", "SANDBOX_RELEASE_MISMATCH");
    const cutoff = a.expiresAt && (!w.nativeExpiresAt || a.expiresAt < w.nativeExpiresAt) ? a.expiresAt : w.nativeExpiresAt;
    return repo.update(w, { releasedHistory: { instanceId: w.instanceId, nodeId: a.nodeId, poolId: a.poolId, providerId: w.providerId },
      state: "stopped", instanceId: null, providerId: null, nativeExpiresAt: cutoff });
  }
  async function current(id: string, org: string) {
    const w = await repo.read(id, org);
    if (!w) throw new WorkspaceError(404, "工作台不存在。", "SANDBOX_WORKSPACE_MISSING");
    return w;
  }
  async function authorized(actor: Actor, org: string, id: string, action = "workspace.read") {
    const organization = await identity.requireOrg(actor, org, can(actor, action) ? action : undefined);
    if (!organization.active) conflict("组织已停用。", "SANDBOX_ORGANIZATION_DISABLED");
    const row = await current(id, org);
    const member = await identity.membership(org, actor.userId);
    const context = { organizationId: org, memberId: member?.id, ownerMemberId: row.memberId };
    if (!can(actor, action, context) && !can(member, action, context)) {
      if (member?.id !== row.memberId) throw new WorkspaceError(404, "工作台不存在。", "SANDBOX_WORKSPACE_MISSING");
      throw new WorkspaceError(403, "无权执行此工作台操作。", "SANDBOX_ACCESS_DENIED");
    }
    return row;
  }
  async function view(w: Workspace, organizationActive = true) {
    const member = await identity.workspaceMember(w.organizationId, w.memberId);
    const {
      id,
      memberId,
      image,
      state,
      persistent,
      expiresAt,
      updatedAt,
      poolId,
      nodeId,
      cpu,
      memoryMb,
      diskGb,
      retained,
      operation,
      error,
    } = w;
    return {
      id,
      memberId,
      image,
      state,
      persistent,
      expiresAt,
      updatedAt,
      poolId,
      nodeId,
      cpu,
      memoryMb,
      diskGb,
      retained,
      operation,
      pendingConfig: publicPending(w),
      error,
      ...visibleFailure(w),
      member,
      actions: organizationActive ? actions(w, !!member?.active && !member.removedAt, runtime.images) : { edit: false, remove: false },
    };
  }
  async function configuration(input: WorkspaceInput, previous?: Workspace) {
    if (previous && input.poolId !== undefined) throw new WorkspaceError(400, "工作台资源池不可修改。", "SANDBOX_POOL_FIXED");
    const pool = await runtime.getPool(previous?.poolId ?? input.poolId ?? runtime.defaultPoolId);
    const base = previous && desired(previous);
    const image = input.image ?? base?.image ?? deps.image;
    const cpu = input.cpu ?? base?.cpu ?? runtime.defaults.cpu;
    const memoryMb = input.memoryMb ?? base?.memoryMb ?? runtime.defaults.memoryMb;
    const diskGb = input.diskGb ?? base?.diskGb ?? runtime.defaults.diskGb;
    const expiresAt =
      input.expiresAt !== undefined
        ? new Date(input.expiresAt)
        : (base?.expiresAt ?? new Date(Date.now() + (pool.defaultLeaseSeconds ?? 2592000) * 1000));
    if (
      !runtime.images.includes(image) ||
      !Number.isFinite(cpu) ||
      cpu <= 0 ||
      !Number.isSafeInteger(memoryMb) ||
      memoryMb <= 0 ||
      memoryMb > 2147483647 ||
      !Number.isSafeInteger(diskGb) ||
      diskGb <= 0 ||
      diskGb > 2147483647 ||
      (previous && diskGb < previous.diskGb)
    )
      throw new WorkspaceError(400, "镜像或资源配置无效，存储仅可扩容。", "SANDBOX_CONFIG_INVALID");
    if (
      !Number.isFinite(expiresAt.getTime()) ||
      lease(expiresAt) < 60 ||
      lease(expiresAt) > (pool.maxLeaseSeconds ?? 94608000)
    )
      throw new WorkspaceError(400, "到期时间需在资源池允许的租期内，至少保留 60 秒。", "SANDBOX_LEASE_INVALID");
    const resources = { cpu, memoryMb, diskGb };
    const pinned =
      previous && previous.state !== "ready"
        ? await runtime.validateStored(pool, resources, previous)
        : await runtime.select(pool, resources, previous);
    return { poolId: pool.id, image, cpu, memoryMb, diskGb, expiresAt, ...pinned };
  }
  function protect(w: Workspace) {
    if (!pinnedStorage(w)) conflict(invalidStorage, "SANDBOX_STORAGE_INVALID");
  }
  /** Checks membership independently of native readiness so a restart is not mistaken for revoked access. */
  async function ownedWorkspace(actor: Actor, org: string, id: string) {
    await identity.requireOrg(actor, org);
    const access = await identity.membership(org, actor.userId);
    const row = await repo.read(id, org);
    return row && access?.id === row.memberId && can(access, "workspace.open", { ownerMemberId: row.memberId }) ? row : null;
  }
  /** Read the current binding before a command discards its expiry evidence between worker ticks. */
  async function observeExpiry(w: Workspace) {
    if (!w.nodeId || !w.instanceId || w.createPending || !["ready", "stopped"].includes(w.state)) return w;
    const a = await cluster.get(w.instanceId);
    if (a?.state === "released") return recordRelease(w, a);
    if (w.state === "stopped") return conflict("历史实例未获匹配的释放回执，请运维核实。", "SANDBOX_RELEASE_MISSING");
    if (!a) return w;
    if (a.nodeId !== w.nodeId || a.poolId !== w.poolId || (a.state === "active" && a.providerId !== w.providerId))
      conflict("实例与原节点不一致，需要运维核实。", "SANDBOX_NODE_MISMATCH");
    if (a.state === "expired")
      return repo.update(w, {
        state: "expired",
        providerId: null,
        nativeExpiresAt: new Date(
          Math.min(expiry(w)?.getTime() ?? Infinity, a.expiresAt?.getTime() ?? Infinity, Date.now()),
        ),
      });
    if (a.state === "active" && a.expiresAt && (!w.nativeExpiresAt || a.expiresAt < w.nativeExpiresAt))
      return repo.update(w, { nativeExpiresAt: a.expiresAt });
    return w;
  }
  /** Manifest access includes the registered replacement during bootstrap, before liveTarget is ready. */
  async function runtimeWorkspace(id: string) {
    const w = await repo.byInstance(id);
    if (!w) return null;
    const bootstrapping =
      w.state === "starting" && w.createPending && (w.operation === "start" || w.operation === "restart");
    const until = bootstrapping && w.pendingConfig?.renewLease ? launchDeadline(w) : expiry(w);
    // The new instance may request its manifest during bootstrap; a previous instance is never authorized after intent changes.
    if (
      w.retained ||
      (w.operation && !bootstrapping) ||
      !["ready", "starting"].includes(w.state) ||
      (until && until <= new Date()) ||
      (w.state === "ready" && !until) ||
      !can(await identity.activeMember(w.organizationId, w.memberId), "workspace.open", { ownerMemberId: w.memberId })
    )
      return null;
    return { organizationId: w.organizationId, memberId: w.memberId, workspaceId: w.id };
  }

  const active = (w: Workspace) => identity.activeMember(w.organizationId, w.memberId);
  async function resolveCreate(w: Workspace, allocation: Allocation | null) {
    if (!allocation) conflict("尚未查到原创建请求，已保留原实例标识和节点，请重试对账。", "SANDBOX_ALLOCATION_UNCONFIRMED");
    const a = allocation!;
    if (a.nodeId !== w.nodeId || a.poolId !== w.poolId) conflict("实例与原节点不一致，需要运维核实。", "SANDBOX_NODE_MISMATCH");
    if (a.state === "uncertain" || a.state === "creating" || a.state === "releasing") return w;
    if (a.state === "active" && (!a.providerId || !a.expiresAt)) conflict("实例信息不完整，等待对账。", "SANDBOX_ALLOCATION_INCOMPLETE");
    const launching = w.operation === "start" || w.operation === "restart";
    const deadline = new Date(Math.min(a.expiresAt?.getTime() ?? Infinity, launchDeadline(w)?.getTime() ?? Infinity));
    if (a.state === "expired" || (a.state === "active" && deadline <= new Date()))
      return repo.update(w, {
        state: "expired",
        operation: launching ? (a.state === "active" ? "stop" : null) : w.operation,
        nativeExpiresAt: new Date(Math.min(Date.now(), a.expiresAt?.getTime() ?? Infinity)),
        createPending: false,
        providerId: a.providerId,
        pendingConfig: null,
        error: null,
      });
    if (a.state !== "active") {
      return repo.update(w, {
        createPending: false,
        providerId: null,
        state: "failed",
        error: "原实例未成功运行，可重试。",
      });
    }
    return repo.update(w, {
      createPending: false,
      providerId: a.providerId,
      nativeExpiresAt: deadline,
      ...(launching && w.pendingConfig
        ? { ...publicPending(w), expiresAt: new Date(w.pendingConfig.expiresAt), pendingConfig: null }
        : {}),
      state: "ready",
      operation: launching ? null : w.operation,
      retained: launching ? false : w.retained,
      error: null,
    });
  }
  const createAttempt = (w: Workspace) => {
    trustImage(w);
    const config = desired(w);
    return cluster.create({
      instanceId: w.instanceId!,
      workspaceId: w.id,
      image: config.image,
      persistent: true,
      poolId: w.poolId!,
      nodeId: w.nodeId!,
      leaseSeconds: w.createLeaseSeconds!,
      cpu: config.cpu,
      memoryMb: config.memoryMb,
      diskGb: config.diskGb,
    });
  };
  async function submit(w: Workspace) {
    let allocation;
    try {
      allocation = await createAttempt(w);
    } catch (e) {
      if (!(e instanceof ClusterError && e.definitive)) throw e;
      const rejection = rejectedCreate(e);
      const row = await repo.rejectAttempt(w, rejection.message);
      // Only the matching attempt can publish a reason. A newer intent owns its own receipt.
      if (!row) return (await repo.read(w.id, w.organizationId)) ?? null;
      if (row.error) rememberFailure(row, operationFailure(rejection));
      return row;
    }
    return resolveCreate(w, allocation);
  }
  /** The instance ID is committed before the first POST. An unknown creation never becomes a successful delete. */
  async function advance(original: Workspace): Promise<Workspace | null> {
    let w = original;
    try {
      protect(w);
      if (w.operation === "start" || w.operation === "restart") requireRuntime();
      w = await observeExpiry(w);
      if (w.releasedHistory && !w.instanceId && !w.createPending && w.operation === "stop" && expired(w)) {
        // A verified exit completes the expiry stop even if Cluster cannot yet forget its history.
        w = await repo.update(w, { state: "expired", operation: null, pendingConfig: null, error: null });
      }
      w = await forgetReleased(w);
      if ((w.operation === "start" || w.operation === "restart") && launchExpired(w))
        w = await repo.update(w, { operation: "stop" });
      if (w.createPending && w.instanceId) {
        const allocation = await cluster.get(w.instanceId);
        // A crash between committing the outbox ID and sending POST is recovered using its immutable idempotency parameters.
        if (
          !allocation &&
          (w.operation === "start" || w.operation === "restart") &&
          w.createLeaseSeconds &&
          (await active(w)) &&
          launchDeadline(w)! > new Date()
        ) {
          await runtime.verifyLocation(w);
          return await submit(w);
        }
        w = await resolveCreate(w, allocation);
        if (w.createPending || !w.operation) return w;
        if (w.error && (w.operation === "start" || w.operation === "restart")) return w;
      }
      if (!w.operation) return w;
      await runtime.verifyLocation(w);
      if (w.instanceId) {
        // Re-check a staged restart after worker downtime before dismantling the last running configuration.
        if (w.operation === "restart" && w.state === "ready") {
          trustImage(w);
          const config = desired(w);
          if (!launchDeadline(w) || lease(launchDeadline(w)!) < 60) conflict("请先延长工作台租期。", "SANDBOX_RENEW_REQUIRED");
          await runtime.select(await runtime.getPool(w.poolId!), config, w);
        }
        if (!(await cluster.remove(w.instanceId))) return w;
        w = await repo.update(w, {
          instanceId: null,
          providerId: null,
          state: expired(w) ? "expired" : "stopped",
          error: null,
        });
      }
      if (w.operation === "delete") {
        if (!(await cleanupWorkspace(cluster.runtime, w, deps.image, async cleanup => {
          const { failureCode: _, ...progress } = cleanup;
          w = await repo.update(w, { cleanup: progress, error: null });
        }))) return w;
        await repo.erase(w);
        failures.delete(w.id);
        return null;
      }
      if (w.operation === "retain" || w.operation === "stop") {
        return repo.update(w, {
          state: expired(w) ? "expired" : "stopped",
          operation: null,
          pendingConfig: null,
          error: null,
        });
      }
      if (!(await active(w))) conflict("成员或组织已停用。", "SANDBOX_MEMBERSHIP_INACTIVE");
      trustImage(w);
      const config = desired(w);
      const end = launchDeadline(w);
      if (!end || lease(end) < 60) conflict("租期已结束或不足 60 秒，请延长到期时间。", "SANDBOX_LEASE_SHORT");
      const pool = await runtime.getPool(w.poolId!);
      await runtime.select(pool, config, w);
      const instanceId = crypto.randomUUID();
      w = await repo.update(w, {
        state: "starting",
        instanceId,
        providerId: null,
        createPending: true,
        createLeaseSeconds: lease(end!),
        error: null,
      });
      return await submit(w);
    } catch (e) {
      const latest = await repo.read(w.id, w.organizationId);
      if (!latest || latest.revision !== w.revision) return latest ?? null;
      const message = safeError(e);
      const failure = operationFailure(e);
      const cleanup = latest.operation === "delete" ? latest.cleanup : null;
      const failureCode = cleanupCode(failure.errorCode);
      const changed = cleanup && cleanup.failureCode !== failureCode;
      const row = latest.error === message && !changed ? latest : await repo.update(latest, {
        error: message, ...(changed ? { cleanup: { ...cleanup, failureCode } } : {}),
      });
      rememberFailure(row, failure);
      return row;
    }
  }
  async function perform(actor: Actor, org: string, id: string, op: Operation | "retry") {
    return exclusive(async () => {
      let w = await authorized(actor, org, id, "workspace." + op);
      protect(w);
      // Stop revokes access on commit; expiry is observed before start or restart.
      if (op === "start" || op === "restart") w = await observeExpiry(w);
      if (op === "retry") return w.operation ? advance(await repo.update(w, {
        error: null, ...(w.cleanup?.failureCode ? { cleanup: { ...w.cleanup, failureCode: undefined } } : {}),
      })) : w;
      if (op === "delete" && w.operation !== "delete") {
        if (!actions(w, false, runtime.images).remove) conflict("请先对账当前操作。", "SANDBOX_RECONCILE_REQUIRED");
        return advance(await repo.update(w, { operation: "delete", error: null }));
      }
      if (w.operation && w.operation !== op) conflict("已有操作正在处理。", "SANDBOX_OPERATION_ACTIVE");
      if (w.operation) return advance(w);
      if (
        (op === "restart" || op === "start") &&
        (!(await active(w)) || expired(w) || !expiry(w) || lease(expiry(w)!) < 60)
      )
        conflict("成员已停用或租期已结束。", "SANDBOX_LAUNCH_BLOCKED");
      if (op === "start" && w.state === "ready" && !w.retained) return w;
      if (op === "restart" && w.state !== "ready") conflict("只有运行中的工作台可以重启。", "SANDBOX_RESTART_BLOCKED");
      if (op === "start" || op === "restart") {
        trustImage(w);
        const p = await runtime.getPool(w.poolId!);
        await runtime.select(p, w, w);
      }
      w = await repo.update(w, { operation: op, error: null });
      return advance(w);
    });
  }
  return {
    view,
    perform,
    async list(actor: Actor, org: string) {
      const organization = await identity.requireOrg(actor, org, "workspace.read");
      return Promise.all((await repo.list(org)).map((w) => view(w, organization.active)));
    },
    async assign(actor: Actor, org: string, memberId: string, input: WorkspaceInput = {}) {
      return exclusive(async () => {
        await identity.requireOrg(actor, org, "workspace.assign");
        if (input.startNow) await identity.requireOrg(actor, org, "workspace.start");
        if (!(await identity.activeMember(org, memberId))) throw new WorkspaceError(404, "有效成员不存在。", "SANDBOX_MEMBER_MISSING");
        const old = await repo.byMember(org, memberId);
        if (old) {
          if (old.operation === "delete") conflict("旧工作台仍在清理。", "SANDBOX_CLEANUP_ACTIVE");
          return old;
        }
        if (!deps.persistent) conflict("部署尚未验证持久化挂载。", "SANDBOX_MOUNT_UNVERIFIED");
        requireRuntime();
        const config = await configuration(input);
        const w = await identity.withActiveAssignee(actor, org, memberId, (tx) =>
          createWorkspaceRepository(tx).assign({
            ...config,
            organizationId: org,
            memberId,
            persistent: true,
            operation: input.startNow ? "start" : null,
          }),
        );
        return input.startNow ? ((await advance(w)) ?? w) : w;
      });
    },
    async patch(actor: Actor, org: string, id: string, input: WorkspaceInput) {
      return exclusive(async () => {
        let w = await authorized(actor, org, id, "workspace.update");
        protect(w);
        w = await observeExpiry(w);
        if (!actions(w, !!(await active(w)), runtime.images).edit) conflict("当前成员或工作台状态不允许修改配置。", "SANDBOX_EDIT_BLOCKED");
        if (w.state === "ready") await identity.requireOrg(actor, org, "workspace.restart");
        const renewLease = input.expiresAt !== undefined || !!w.pendingConfig?.renewLease;
        if (expired(w) && (!renewLease || (input.expiresAt !== undefined && new Date(input.expiresAt) <= new Date())))
          conflict("工作台已到期，请指定新的到期时间。", "SANDBOX_EXPIRED");
        if (w.state === "ready") requireRuntime();
        const config = await configuration(input, w);
        const row =
          w.state === "ready"
            ? await repo.update(w, {
                operation: "restart",
                error: null,
                pendingConfig: {
                  image: config.image,
                  cpu: config.cpu,
                  memoryMb: config.memoryMb,
                  diskGb: config.diskGb,
                  expiresAt: config.expiresAt.toISOString(),
                  renewLease,
                },
              })
            : await repo.update(w, {
                ...config,
                pendingConfig: null,
                error: null,
                operation: null,
                state: w.state === "expired" ? "stopped" : w.state,
                nativeExpiresAt: renewLease ? null : w.nativeExpiresAt,
              });
        return row.operation ? ((await advance(row)) ?? row) : row;
      });
    },
    async mine(actor: Actor, org: string) {
      await identity.requireOrg(actor, org);
      const member = await identity.membership(org, actor.userId);
      return member && can(member, "workspace.read", { ownerMemberId: member.id }) ? ((await repo.byMember(org, member.id)) ?? null) : null;
    },
    async get(actor: Actor, org: string, id: string) {
      return authorized(actor, org, id);
    },
    async start(actor: Actor, org: string, id: string) {
      return (await perform(actor, org, id, "start"))!;
    },
    async stop(actor: Actor, org: string, id: string) {
      return (await perform(actor, org, id, "stop"))!;
    },
    /** 仅核验逻辑工作台归属，停机和正常重启不改变归属。调用方已锁定成员。 */
    lockWorkspaceOwner(tx: import("drizzle-orm/postgres-js").PostgresJsDatabase, scope: {
      workspaceId: string; organizationId: string; memberId: string;
    }) {
      return createWorkspaceRepository(tx).lockOwner(scope.workspaceId, scope.organizationId, scope.memberId);
    },
    /** The caller holds an active membership lock and supplies the same transaction connection. */
    async lockWorkbenchTarget(
      connection: import("drizzle-orm/postgres-js").PostgresJsDatabase,
      binding: { workspaceId: string; organizationId: string; memberId: string; instanceId: string },
    ) {
      const row = await createWorkspaceRepository(connection).lockTarget(
        binding.workspaceId,
        binding.organizationId,
        binding.memberId,
        binding.instanceId,
      );
      return row ? liveTarget(row) : null;
    },
    async ownedTarget(actor: Actor, org: string, id: string) {
      const row = await ownedWorkspace(actor, org, id);
      return row ? liveTarget(row) : null;
    },
    /** Preserves authorized ownership while the native target is temporarily unavailable; never starts a workspace. */
    async ownedConnection(actor: Actor, org: string, id: string) {
      const row = await ownedWorkspace(actor, org, id);
      return row ? { target: liveTarget(row) } : null;
    },
    async adminTarget(actor: Actor, org: string, id: string) {
      await identity.requireOrg(actor, org, "workspace.read");
      const row = await authorized(actor, org, id);
      return { workspace: await view(row), target: (await active(row)) ? liveTarget(row) : null };
    },
    /** Distinguish an inactive membership from an unavailable runtime without granting instance access. */
    async runtimeBinding(instanceId: string) {
      const row = await repo.byInstance(instanceId);
      if (!row) return null;
      const memberActive = can(await active(row), "workspace.open", { ownerMemberId: row.memberId });
      const latest = await repo.byInstance(instanceId);
      if (!latest || latest.id !== row.id || latest.revision !== row.revision) return null;
      return { workspaceId: row.id, instanceId, memberActive };
    },
    /** Resolves a proven instance credential only while its bound workspace is running. */
    async runtimeIdentity(instanceId: string) {
      const row = await repo.byInstance(instanceId);
      if (!row || !liveTarget(row)) return null;
      const { organizationId, memberId } = row;
      const current = await identity.directory.member({ organizationId, memberId });
      if (!current || !can(current, "workspace.open", { organizationId, memberId, ownerMemberId: memberId })) return null;
      // Identity lookup crosses a package boundary. Recheck the binding if a stop or replacement raced it.
      const latest = await repo.byInstance(instanceId);
      if (!latest || latest.id !== row.id || latest.revision !== row.revision || !liveTarget(latest)) return null;
      return { userId: current.userId, organizationId, memberId, workspaceId: row.id, instanceId };
    },
    runtimeWorkspace,
    async runtimeScope(id: string) {
      const workspace = await runtimeWorkspace(id);
      return workspace && { organizationId: workspace.organizationId, memberId: workspace.memberId };
    },
    async reconcileSuspensions(after?: string) {
      const rows = await repo.candidates(after);
      let failed = 0;
      for (const r of rows) {
        try {
          await exclusive(async () => {
            let w = await repo.read(r.id, r.organizationId);
            if (!w) return;
            const due = launchExpired(w);
            if (due && ["stopped", "expired"].includes(w.state) && !w.operation && !w.instanceId && !w.createPending && pinnedStorage(w)) {
              if (w.state !== "expired") w = await repo.update(w, { state: "expired" });
              if (w.releasedHistory) await forgetReleased(w);
              return;
            }
            if ((!w.operation || w.operation === "start" || w.operation === "restart") && (due || !(await active(w)))) {
              if (!w.persistent || !w.nodeId) {
                if (w.error !== invalidStorage) await repo.update(w, { error: invalidStorage });
                return;
              }
              w = await repo.update(w, { operation: "stop", error: null });
            }
            if (!w.operation && w.releasedHistory) w = await forgetReleased(w);
            if (w.operation) {
              const result = await advance(w);
              if (result?.error) failed++;
            } else if (pinnedStorage(w) && ["ready", "stopped"].includes(w.state) && w.instanceId && !w.createPending) {
              const a = await cluster.get(w.instanceId);
              if (!a || a.nodeId !== w.nodeId || a.poolId !== w.poolId) return;
              if (a.state === "released") {
                await forgetReleased(await recordRelease(w, a));
              } else if (w.state === "ready" && (a.state === "expired" || a.state === "failed"))
                await repo.update(w, {
                  state: a.state,
                  providerId: null,
                });
            }
          });
        } catch {
          failed++;
        }
      }
      return { after: rows.length === 32 ? rows.at(-1)?.id : undefined, failed };
    },
  };
}
