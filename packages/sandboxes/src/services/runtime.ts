import { can } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import type { Pool, RuntimeNode } from "../adapters/runtime";
import type { createRuntimeLock, Workspaces } from "../repositories/workspaces";
import { WorkspaceError, type SandboxDependencies, type Workspace } from "../types";
import { nodeConnectionOrigin, poolPurpose, poolTags, runtimePolicies, type RuntimeKind } from "./runtime-policy";

export interface Dimensions {
  cpu: number;
  memoryMb: number;
  diskGb: number;
}
interface NodeView {
  id: string;
  poolId: string;
  name: string;
  mode: Pool["schedulingMode"];
  active: boolean;
  healthy: boolean;
  protected: boolean;
  baseUrl: string;
  workspaceRoot: string;
  allocatedCount: number;
  maxSandboxes?: number;
  capacity?: Dimensions;
  allocated?: Dimensions;
  reservedDiskGb?: number;
  inventoryComplete?: boolean;
  countInventoryComplete: boolean;
  configurationLocked: boolean;
}
/** Management writes contain caller-owned labels only; the route supplies the immutable purpose. */
export interface PoolInput {
  name?: string;
  tags?: string[];
  mode?: "count" | "resources";
  defaultLeaseSeconds?: number;
  maxLeaseSeconds?: number;
  active?: boolean;
}
export interface NodeInput {
  name?: string;
  poolId?: string;
  baseUrl?: string;
  apiKey?: string;
  workspaceRoot?: string;
  active?: boolean;
  maxSandboxes?: number;
  cpuCapacity?: number;
  memoryCapacityMb?: number;
  diskCapacityGb?: number;
}
const dimensions = ["cpu", "memoryMb", "diskGb"] as const;
const terminal = new Set(["released", "expired", "failed"]);
const zeros = (): Dimensions => ({ cpu: 0, memoryMb: 0, diskGb: 0 });
/** Sum decimal core reservations at a common scale before comparing with a budget. */
function decimalTotal(values: number[]) {
  let coefficient = 0n, scale = 0;
  for (const value of values) {
    const [mantissa, exponent = "0"] = String(value).split("e");
    const [whole, fraction = ""] = mantissa!.split(".");
    const places = fraction.length - Number(exponent);
    const next = Math.max(scale, places);
    coefficient = coefficient * 10n ** BigInt(next - scale) + BigInt(whole! + fraction) * 10n ** BigInt(next - places);
    scale = next;
  }
  return { positive: coefficient > 0n, value: Number(`${coefficient}e-${scale}`) };
}
const fail = (message: string, code: NonNullable<WorkspaceError["code"]>): never => {
  throw new WorkspaceError(409, message, code);
};
const bad = (message: string, code: NonNullable<WorkspaceError["code"]>): never => {
  throw new WorkspaceError(400, message, code);
};
const fixedTarget = (n: RuntimeNode) => JSON.stringify([n.transportMode, n.baseUrl, n.routeHost ?? null]);
const safeName = (s?: string) => (s === undefined ? undefined : s.trim() || bad("名称不能为空。", "SANDBOX_NAME_REQUIRED"));
function platform(actor: Actor, action: string) {
  if (!can(actor, action)) throw new WorkspaceError(403, "需要系统管理员权限。", "SANDBOX_ADMIN_REQUIRED");
}

/** Computes resource-mode reservations from logical data and live inventory under the same scheduling lock as writes. */
export function createRuntimeService(
  deps: Omit<SandboxDependencies, "db">,
  repo: Workspaces,
  exclusive: ReturnType<typeof createRuntimeLock>,
  kind: RuntimeKind = "workspace",
) {
  const api = deps.cluster.runtime;
  const defaultPoolId = kind === "workspace" ? deps.poolId ?? "default" : deps.toolPoolId ?? "tool-default";
  const defaultNodeId = kind === "workspace" ? deps.nodeId ?? "local-node" : deps.toolNodeId ?? "tool-local-node";
  const policy = runtimePolicies[kind];
  const defaults = { cpu: deps.cpu ?? 1, memoryMb: deps.memoryMb ?? 1024, diskGb: deps.diskGb ?? 5 };
  const images = [...new Set([deps.image, ...(deps.images ?? [])])];
  let initialization: Promise<void> | undefined;
  const initialize = () =>
    (initialization ??= api.initialize(defaultPoolId, kind).catch((e) => {
      initialization = undefined;
      throw e;
    }));
  const pools = async () => {
    await initialize();
    return (await api.pools()).filter(p => poolPurpose(p.tags) === kind);
  };
  const missing = (): never => { throw new WorkspaceError(404, "资源不存在。", "NOT_FOUND"); };
  const getPool = async (id: string) => (await pools()).find((p) => p.id === id) ?? missing();
  const getNode = async (id: string) => {
    await initialize();
    const node = await api.node(id);
    await getPool(node.poolId);
    return node;
  };
  const verifyNode = (n: RuntimeNode, w: Workspace) => {
    if (n.id !== w.nodeId || n.poolId !== w.poolId || n.workspaceRoot !== w.nodeRoot || fixedTarget(n) !== w.nodeTarget)
      fail("原节点或持久化目录已变更，需要运维核实。", "SANDBOX_STORAGE_CHANGED");
  };
  async function usage(n: RuntimeNode, skip?: Workspace, strict = false) {
    const logical = (kind === "workspace" ? await repo.onNode(n.id) : []).filter((w) => w.id !== skip?.id);
    const healthy = n.healthStatus === "healthy";
    let countInventoryComplete = healthy || strict;
    let complete = countInventoryComplete;
    let inventory;
    try {
      inventory = await api.inventory(n.id, healthy || strict);
    } catch (e) {
      if (strict) throw e;
      complete = false;
      countInventoryComplete = false;
      inventory = await api.inventory(n.id, false);
    }
    const bindings = inventory.bindings.filter((b) => !terminal.has(b.state) && b.sandbox_id !== skip?.instanceId);
    const allocated = zeros();
    const cpuReservations: number[] = [];
    const byInstance = new Map(logical.map((w) => [w.instanceId, w]));
    const matched = new Set<string>();
    let reservedDiskGb = logical.reduce((s, w) => s + Math.max(w.diskGb, w.pendingConfig?.diskGb ?? 0), 0);
    let allocatedCount = 0;
    for (const b of [...bindings, ...inventory.unbound]) {
      const w = "sandbox_id" in b ? byInstance.get(b.sandbox_id) : undefined;
      allocatedCount++;
      if (w) matched.add(w.id);
      for (const d of dimensions) {
        const value = b.resources?.[d] ?? w?.[d];
        if (value == null) {
          complete = false;
          continue;
        }
        const reserved = Math.max(value, w?.pendingConfig?.[d] ?? 0);
        if (d === "cpu") cpuReservations.push(reserved); else allocated[d] += reserved;
        if (d === "diskGb")
          reservedDiskGb += Math.max(0, value - Math.max(w?.diskGb ?? 0, w?.pendingConfig?.diskGb ?? 0));
      }
    }
    for (const w of logical) {
      if (
        matched.has(w.id) ||
        (!w.instanceId && !w.createPending && w.state === "failed") ||
        (!w.instanceId && !["start", "restart"].includes(w.operation ?? "")) ||
        (w.instanceId && ["expired", "stopped", "failed"].includes(w.state) && !w.createPending)
      )
        continue;
      allocatedCount++;
      cpuReservations.push(Math.max(w.cpu, w.pendingConfig?.cpu ?? 0));
      for (const d of ["memoryMb", "diskGb"] as const) allocated[d] += Math.max(w[d], w.pendingConfig?.[d] ?? 0);
    }
    allocated.cpu = decimalTotal(cpuReservations).value;
    const configurationLocked =
      logical.length > 0 || bindings.length > 0 || inventory.unbound.length > 0 || !countInventoryComplete;
    return { allocated, cpuReservations, allocatedCount, reservedDiskGb, complete, countInventoryComplete, configurationLocked };
  }
  const capacity = (n: RuntimeNode): Dimensions => ({
    cpu: n.cpuCapacity ?? 0,
    memoryMb: n.memoryCapacityMb ?? 0,
    diskGb: n.diskCapacityGb ?? 0,
  });
  async function nodes(pool: Pool): Promise<NodeView[]> {
    return Promise.all(
      (await api.nodes(pool.id)).filter(n => n.poolId === pool.id).map(async (n) => {
        const u = await usage(n);
        return {
          id: n.id,
          poolId: pool.id,
          name: n.name,
          mode: pool.schedulingMode,
          active: n.status === "active",
          healthy: n.healthStatus === "healthy",
          protected: n.id === defaultNodeId,
          baseUrl: nodeConnectionOrigin(n.baseUrl),
          workspaceRoot: n.workspaceRoot,
          allocatedCount: u.allocatedCount,
          countInventoryComplete: u.countInventoryComplete,
          configurationLocked: u.configurationLocked,
          ...(pool.schedulingMode === "count"
            ? { maxSandboxes: n.maxSandboxes ?? 0 }
            : {
                capacity: capacity(n),
                allocated: u.allocated,
                reservedDiskGb: u.reservedDiskGb,
                inventoryComplete: u.complete,
              }),
        };
      }),
    );
  }
  function available(n: NodeView) {
    if (!n.active || !n.healthy || !n.countInventoryComplete) return false;
    if (n.maxSandboxes !== undefined) return n.allocatedCount < n.maxSandboxes;
    return (
      n.inventoryComplete &&
      dimensions.every((d) => {
        const used = d === "diskGb" ? n.reservedDiskGb : n.allocated?.[d];
        return (n.capacity?.[d] ?? 0) > (used ?? 0);
      })
    );
  }
  const summary = async (p: Pool) => {
    const ns = await nodes(p);
    const capacity = zeros(),
      allocated = zeros();
    for (const n of ns)
      for (const d of ["memoryMb", "diskGb"] as const) {
        capacity[d] += n.capacity?.[d] ?? 0;
        allocated[d] += n.allocated?.[d] ?? 0;
      }
    capacity.cpu = decimalTotal(ns.map(n => n.capacity?.cpu ?? 0)).value;
    allocated.cpu = decimalTotal(ns.map(n => n.allocated?.cpu ?? 0)).value;
    return {
      id: p.id,
      name: p.name,
      tags: p.tags!,
      mode: p.schedulingMode,
      active: p.status === "active",
      protected: p.id === defaultPoolId,
      defaultLeaseSeconds: p.defaultLeaseSeconds ?? policy.leaseSeconds,
      maxLeaseSeconds: p.maxLeaseSeconds ?? policy.maxLeaseSeconds,
      nodeCount: ns.length,
      availableNodeCount: p.status === "active" ? ns.filter(available).length : 0,
      countInventoryComplete: ns.every((n) => n.countInventoryComplete),
      allocatedCount: ns.reduce((s, n) => s + n.allocatedCount, 0),
      capacityCount: ns.reduce((s, n) => s + (n.maxSandboxes ?? 0), 0),
      ...(p.schedulingMode === "resources"
        ? {
            resources: {
              capacity,
              allocated,
              reservedDiskGb: ns.reduce((s, n) => s + (n.reservedDiskGb ?? 0), 0),
              inventoryComplete: ns.every((n) => n.inventoryComplete),
            },
          }
        : {}),
    };
  };
  /** Never choose another node once the assignment has recorded a data location. */
  async function select(pool: Pool, resources: Dimensions, previous?: Workspace) {
    if (poolPurpose(pool.tags) !== kind) missing();
    if (pool.status !== "active") fail("资源池已暂停新分配。", "SANDBOX_POOL_PAUSED");
    for (const n of await api.nodes(pool.id)) {
      if (n.poolId !== pool.id) continue;
      if (previous && n.id !== previous.nodeId) continue;
      if (previous) verifyNode(n, previous);
      if (n.status !== "active" || n.healthStatus !== "healthy") continue;
      let u;
      try {
        u = await usage(n, previous, true);
      } catch {
        continue;
      }
      if (
        pool.schedulingMode === "count"
          ? u.allocatedCount < (n.maxSandboxes ?? 0)
          : u.complete &&
            !decimalTotal([...u.cpuReservations, resources.cpu, -capacity(n).cpu]).positive &&
            resources.memoryMb + u.allocated.memoryMb <= capacity(n).memoryMb &&
            resources.diskGb + u.reservedDiskGb <= capacity(n).diskGb
      )
        return { nodeId: n.id, nodeRoot: n.workspaceRoot, nodeTarget: fixedTarget(n) };
    }
    throw new WorkspaceError(
      409,
      previous ? "原数据节点当前无法接纳此配置。" : "资源池中没有可接纳此配置的节点。",
      "NO_ELIGIBLE_NODE", { reason: previous ? "NODE" : "POOL" },
    );
  }
  /** Stopped workspaces reserve their data only; another running workspace may hold the compute slot. */
  async function validateStored(pool: Pool, resources: Dimensions, previous: Workspace) {
    const n = await api.node(previous.nodeId!);
    verifyNode(n, previous);
    if (pool.schedulingMode === "resources") {
      const limits = capacity(n);
      if (resources.cpu > limits.cpu || resources.memoryMb > limits.memoryMb)
        throw new WorkspaceError(409, "配置超过原数据节点的计算容量。", "NO_ELIGIBLE_NODE", { reason: "NODE_COMPUTE" });
      if (resources.diskGb > previous.diskGb) {
        const u = await usage(n, previous, true);
        if (!u.complete || u.reservedDiskGb + resources.diskGb > limits.diskGb)
          throw new WorkspaceError(409, "原数据节点的存储预留不足或实例资源未知。", "NO_ELIGIBLE_NODE", { reason: "NODE_STORAGE" });
      }
    }
    return { nodeId: n.id, nodeRoot: n.workspaceRoot, nodeTarget: fixedTarget(n) };
  }
  return {
    kind,
    defaults,
    validateStored,
    images,
    defaultPoolId,
    defaultNodeId,
    getPool,
    select,
    initialize,
    /** Read the workspace topology without fetching capacity and native inventories. */
    recoveryPools: pools,
    verifyNode,
    async verifyLocation(w: Workspace) {
      if (!w.nodeId) fail("工作台缺少数据节点配置，请检查工作台资源。", "SANDBOX_NODE_MISSING");
      verifyNode(await getNode(w.nodeId!), w);
    },
    async options(a: Actor, org: string) {
      await deps.identity.requireOrg(a, org, "workspace.options");
      return {
        defaultPoolId,
        defaultImage: deps.image,
        defaults,
        images,
        pools: await Promise.all((await pools()).filter((p) => p.status === "active").map(summary)),
      };
    },
    async pools(a: Actor) {
      platform(a, "pool.read");
      return Promise.all((await pools()).map(summary));
    },
    async nodes(a: Actor, poolId: string) {
      platform(a, "node.read");
      return nodes(await getPool(poolId));
    },
    async writePool(a: Actor, id: string | null, input: PoolInput) {
      platform(a, "pool.manage");
      return exclusive(async () => {
        const p = id ? await getPool(id) : null;
        if (p && input.mode && p.schedulingMode !== input.mode) bad("资源池模式不可变更。", "SANDBOX_POOL_MODE_FIXED");
        const name = safeName(input.name) ?? p?.name;
        const def = input.defaultLeaseSeconds ?? p?.defaultLeaseSeconds ?? policy.leaseSeconds;
        const max = input.maxLeaseSeconds ?? p?.maxLeaseSeconds ?? policy.maxLeaseSeconds;
        const tags = input.tags === undefined ? p?.tags ?? [policy.tag] : poolTags(kind, input.tags);
        if (
          !name ||
          !Number.isSafeInteger(def) ||
          !Number.isSafeInteger(max) ||
          def < 60 ||
          max < def ||
          max > 94608000
        )
          bad("请检查资源池名称及租期。", "SANDBOX_POOL_SETTINGS_INVALID");
        const newId = id ?? crypto.randomUUID();
        await api.mutate(id ? "pools/" + encodeURIComponent(id) : "pools", id ? "PUT" : "POST", {
          id: newId,
          name,
          tags,
          scheduling_mode: input.mode ?? p?.schedulingMode,
          default_lease_seconds: def,
          max_lease_seconds: max,
          status: input.active === undefined ? undefined : input.active ? "active" : "disabled",
        });
        return summary(await getPool(newId));
      });
    },
    async deletePool(a: Actor, id: string) {
      platform(a, "pool.manage");
      return exclusive(async () => {
        await getPool(id);
        if (id === defaultPoolId) fail("内置资源池不可删除。", "SANDBOX_BUILTIN_POOL_PROTECTED");
        if ((await repo.inPool(id)).length || (await api.nodes(id)).length) fail("资源池仍有关联节点或工作台。", "SANDBOX_POOL_REFERENCED");
        await api.mutate("pools/" + encodeURIComponent(id), "DELETE");
      });
    },
    async writeNode(a: Actor, id: string | null, input: NodeInput) {
      platform(a, "node.manage");
      return exclusive(async () => {
        const n = id ? await getNode(id) : null;
        const poolId = input.poolId ?? n?.poolId ?? bad("请选择资源池。", "SANDBOX_POOL_REQUIRED");
        const p = await getPool(poolId);
        const name = safeName(input.name) ?? n?.name;
        const baseUrl = input.baseUrl ?? n?.baseUrl;
        const root = input.workspaceRoot ?? n?.workspaceRoot;
        if (
          !name ||
          !root ||
          // oxlint-disable-next-line no-control-regex -- 挂载路径的每一段都不允许 C0 控制字符。
          !/^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+$/.test(root) ||
          root.split("/").some((s) => s === "." || s === "..")
        )
          bad("节点目录无效。", "SANDBOX_NODE_DIRECTORY_INVALID");
        if (input.baseUrl !== undefined || !n) {
          const u = baseUrl && URL.canParse(baseUrl) ? new URL(baseUrl) : null;
          if (
            !u ||
            !["http:", "https:"].includes(u.protocol) ||
            u.username ||
            u.password ||
            u.search ||
            u.hash ||
            u.pathname !== "/"
          )
            bad("节点连接地址无效。", "SANDBOX_NODE_ADDRESS_INVALID");
          if (baseUrl !== n?.baseUrl) {
            for (const candidate of await api.pools())
              if ((await api.nodes(candidate.id)).some(other => other.id !== n?.id && nodeConnectionOrigin(other.baseUrl) === nodeConnectionOrigin(baseUrl!)))
                fail("节点连接地址已登记，请为不同资源池使用独立节点。", "SANDBOX_NODE_ADDRESS_TAKEN");
          }
        }
        if (
          (!n && !input.apiKey) ||
          // oxlint-disable-next-line no-control-regex -- 拒绝凭据中的 C0 控制字符。
          (input.apiKey !== undefined && (!input.apiKey.trim() || /[\x00-\x1f]/.test(input.apiKey)))
        )
          bad("节点凭据无效。", "SANDBOX_NODE_CREDENTIAL_INVALID");
        if (n && (poolId !== n.poolId || baseUrl !== n.baseUrl || root !== n.workspaceRoot)) {
          if ((await repo.onNode(n.id)).length) fail("有工作台引用的节点无法更改数据位置。", "SANDBOX_NODE_STORAGE_REFERENCED");
          const inventory = await api.inventory(n.id);
          if (inventory.unbound.length || inventory.bindings.some((b) => !terminal.has(b.state)))
            fail("有运行实例的节点无法更改数据位置。", "SANDBOX_NODE_STORAGE_ACTIVE");
          if (baseUrl !== n.baseUrl && !input.apiKey) bad("更换节点地址时必须重新提供凭据。", "SANDBOX_NODE_CREDENTIAL_REQUIRED");
        }
        const resizing = (["cpuCapacity", "memoryCapacityMb", "diskCapacityGb", "maxSandboxes"] as const).some(
          key => input[key] !== undefined && input[key] !== n?.[key],
        );
        const u =
          n && resizing
            ? await usage(n, undefined, true)
            : { allocated: zeros(), allocatedCount: 0, cpuReservations: [], reservedDiskGb: 0, complete: true };
        if (p.schedulingMode === "count") {
          if (
            input.cpuCapacity !== undefined ||
            input.memoryCapacityMb !== undefined ||
            input.diskCapacityGb !== undefined
          )
            bad("数量池仅接受数量容量。", "SANDBOX_COUNT_REQUIRED");
          const max = input.maxSandboxes ?? n?.maxSandboxes;
          if (max == null || max < (n ? 0 : 1)) bad("数量容量无效。", "SANDBOX_COUNT_INVALID");
          if (max! < u.allocatedCount) fail("容量低于已分配数量。", "SANDBOX_COUNT_IN_USE");
        } else {
          if (input.maxSandboxes !== undefined) bad("资源池需要 CPU、内存和存储容量。", "SANDBOX_DIMENSIONS_REQUIRED");
          const c = {
            cpu: input.cpuCapacity ?? n?.cpuCapacity,
            memoryMb: input.memoryCapacityMb ?? n?.memoryCapacityMb,
            diskGb: input.diskCapacityGb ?? n?.diskCapacityGb,
          };
          if (dimensions.some((d) => !c[d] || c[d]! <= 0)) bad("资源容量必须为正数。", "SANDBOX_DIMENSIONS_INVALID");
          if (decimalTotal([...u.cpuReservations, -c.cpu!]).positive || c.diskGb! < u.reservedDiskGb || c.memoryMb! < u.allocated.memoryMb)
            fail("容量低于已分配资源。", "SANDBOX_DIMENSIONS_IN_USE");
          if (n && !u.complete && dimensions.some((d) => c[d]! < capacity(n)[d])) fail("实例资源未知，无法安全缩容。", "SANDBOX_USAGE_UNKNOWN");
        }
        const newId = id ?? crypto.randomUUID();
        await api.mutate(id ? "servers/" + encodeURIComponent(id) : "servers", id ? "PUT" : "POST", {
          id: newId,
          pool_id: poolId,
          name,
          base_url: baseUrl,
          workspace_root: root,
          api_key: input.apiKey,
          max_sandboxes: input.maxSandboxes,
          cpu_capacity: input.cpuCapacity,
          memory_capacity_mb: input.memoryCapacityMb,
          disk_capacity_gb: input.diskCapacityGb,
          gpu_capacity: p.schedulingMode === "resources" && !n ? 0 : undefined,
          status: input.active === undefined ? undefined : input.active ? "active" : n?.status === "disabled" ? undefined : "draining",
        });
        return (await nodes(p)).find((n) => n.id === newId);
      });
    },
    async deleteNode(a: Actor, id: string) {
      platform(a, "node.manage");
      return exclusive(async () => {
        await getNode(id);
        if (id === defaultNodeId) fail("内置节点不可删除。", "SANDBOX_BUILTIN_NODE_PROTECTED");
        if ((await repo.onNode(id)).length) fail("节点仍有关联工作台。", "SANDBOX_NODE_REFERENCED");
        const inventory = await api.inventory(id);
        if (inventory.unbound.length || inventory.bindings.some((b) => !terminal.has(b.state)))
          fail("节点仍有关联实例。", "SANDBOX_NODE_ALLOCATED");
        await api.mutate("servers/" + encodeURIComponent(id), "DELETE");
      });
    },
    async check(a: Actor, id: string) {
      platform(a, "node.manage");
      const n = await getNode(id);
      await api.mutate("servers/" + encodeURIComponent(id) + "/health-check", "POST");
      return (await nodes(await getPool(n.poolId))).find((n) => n.id === id);
    },
    async instances(a: Actor, id: string) {
      platform(a, "node.read");
      const n = await getNode(id);
      const inventory = await api.inventory(id, false);
      const rows = await Promise.all(
        inventory.bindings
          .filter((b) => !terminal.has(b.state) && b.pool_id === n.poolId && b.server_id === n.id)
          .map(async (b) => {
            // Only our logical workspaces use UUID allocation IDs; generic Cluster callers may use arbitrary strings.
            const w = kind === "workspace" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.sandbox_id)
              ? await repo.byInstance(b.sandbox_id) : undefined;
            return {
              id: b.provider_sandbox_id ?? b.sandbox_id,
              instanceId: b.sandbox_id,
              providerId: b.provider_sandbox_id,
              state: b.state,
              poolId: n.poolId,
              nodeId: id,
              expiresAt: b.expires_at === null ? null : new Date(b.expires_at),
              resources: b.resources,
              ...(w
                ? {
                    workspaceId: w.id,
                    organizationId: w.organizationId,
                    memberId: w.memberId,
                    member: await deps.identity.workspaceMember(w.organizationId, w.memberId),
                  }
                : {}),
            };
          }),
      );
      return rows;
    },
  };
}
export type RuntimeService = ReturnType<typeof createRuntimeService>;
