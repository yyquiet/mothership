import { can } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import { ClusterError } from "../adapters/cluster";
import type { RuntimeNode } from "../adapters/runtime";
import type { createRuntimeLock, Workspaces } from "../repositories/workspaces";
import { WorkspaceError, type SandboxDependencies, type Workspace } from "../types";
import type { RuntimeService } from "./runtime";
import { liveTarget, pinnedStorage } from "./workspaces";

function enabled(node: RuntimeNode) {
  return node.status === "active" || node.status === "draining";
}

/** Share one concurrency limit across node health checks and per-instance inspection. */
async function scan<T>(items: T[], visit: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(Array.from({ length: Math.min(8, items.length) }, async () => {
    for (const item of queue) await visit(item);
  }));
}

function authorize(actor: Actor) {
  if (!["node.recover", "node.read", "pool.read"].every(key => can(actor, key)))
    throw new WorkspaceError(403, "Recovery denied", "SANDBOX_ADMIN_REQUIRED");
}
function changed(): never {
  throw new WorkspaceError(409, "Workspace binding changed", "SANDBOX_STATE_CHANGED");
}

/** Recovery operates on existing allocations only. No workspace commands or replacement paths are involved. */
export function createRecoveryService(
  deps: Omit<SandboxDependencies, "db">, repo: Workspaces, runtime: RuntimeService,
  exclusive: ReturnType<typeof createRuntimeLock>,
) {
  const { identity, cluster } = deps;
  function checkAccess(actor: Actor) {
    authorize(actor);
    if (deps.runtimeAvailable === false) throw new WorkspaceError(409, "Cloud runtime missing", "SANDBOX_RUNTIME_MISSING");
  }
  function eligible(w: Workspace) {
    return pinnedStorage(w) && !w.pendingConfig && !w.createPending &&
      !w.cleanup && runtime.images.includes(w.image) && liveTarget(w);
  }
  const allowed = async (w: Workspace) => can(await identity.activeMember(w.organizationId, w.memberId),
    "workspace.open", { ownerMemberId: w.memberId });

  async function binding(w: Workspace, node: RuntimeNode) {
    const target = eligible(w);
    if (!target || !enabled(node) || node.healthStatus !== "healthy") return null;
    runtime.verifyNode(node, w);
    const a = await cluster.get(target.instanceId);
    if (!a || a.state !== "active" || !a.expiresAt || a.expiresAt <= new Date() ||
        a.nodeId !== node.id || a.poolId !== w.poolId || a.providerId !== target.providerId) return null;
    return target;
  }
  async function current(id: string, instanceId: string) {
    const w = await repo.byInstance(instanceId);
    if (!w || w.id !== id || !eligible(w)) return changed();
    await runtime.getPool(w.poolId!);
    const target = await binding(w, await cluster.runtime.node(w.nodeId!));
    if (!target || !(await allowed(w))) return changed();
    return { w, target };
  }
  return {
    async candidates(actor: Actor) {
      checkAccess(actor);
      const pools = await runtime.recoveryPools();
      const organizations = new Map(can(actor, "organization.read")
        ? (await identity.directory.organizations(actor)).map(o => [o.id, o.name]) : []);
      const topology: { node: RuntimeNode; poolName: string }[] = [];
      const incomplete = new Set<string>();
      const jobs: { w: Workspace; node: RuntimeNode; poolName: string }[] = [];
      for (const pool of pools) {
        const nodes = await cluster.runtime.nodes(pool.id).catch(() => { incomplete.add(pool.name); return []; });
        for (const node of nodes) {
          if (node.poolId === pool.id) topology.push({ node, poolName: pool.name });
        }
      }
      await scan(topology, async ({ node, poolName }) => {
        if (!enabled(node)) return;
        const { id, poolId } = node;
        // Direct nodes have no periodic health monitor. Refresh only a stale negative result.
        if (node.healthStatus !== "healthy" && node.transportMode === "direct") {
          try {
            await cluster.runtime.mutate("servers/" + encodeURIComponent(id) + "/health-check", "POST");
            node = await cluster.runtime.node(id);
          } catch {
            incomplete.add(poolName + " / " + node.name);
            return;
          }
        }
        if (node.id !== id || node.poolId !== poolId || !enabled(node) || node.healthStatus !== "healthy") {
          incomplete.add(poolName + " / " + node.name);
          return;
        }
        for (const w of await repo.onNode(id)) {
          if (w.poolId === poolId && eligible(w)) jobs.push({ w, node, poolName });
        }
      });
      async function inspect({ w, node, poolName }: typeof jobs[number]) {
        try {
          const target = await binding(w, node);
          if (!target) return;
          const state = await cluster.inspectRuntime(target.instanceId, target.providerId);
          if (state.state !== "exited" || !state.canStart || !(await allowed(w))) return;
          const member = await identity.workspaceMember(w.organizationId, w.memberId);
          if (!member?.active || member.removedAt) return;
          return { id: w.id, instanceId: target.instanceId, providerId: target.providerId,
            poolId: node.poolId, poolName, nodeId: node.id, nodeName: node.name,
            organizationName: organizations.get(w.organizationId) ?? w.organizationId, memberName: member.name };
        } catch {
          // A single old, unreachable or mismatched node must not hide healthy candidates.
          incomplete.add(poolName + " / " + node.name);
        }
      }
      const items: NonNullable<Awaited<ReturnType<typeof inspect>>>[] = [];
      await scan(jobs, async job => {
        const item = await inspect(job);
        if (item) items.push(item);
      });
      items.sort((a, b) => a.poolName.localeCompare(b.poolName) || a.nodeName.localeCompare(b.nodeName) ||
        a.memberName.localeCompare(b.memberName) || a.id.localeCompare(b.id));
      return { items, poolCount: pools.length, nodeCount: topology.length, incomplete: [...incomplete] };
    },
    async start(getActor: () => Promise<Actor>, id: string, instanceId: string) {
      checkAccess(await getActor());
      return exclusive(async () => {
        const { w, target } = await current(id, instanceId);
        const state = await cluster.inspectRuntime(instanceId, target.providerId);
        // Session revocation, organization suspension and role changes need not revise the workspace.
        checkAccess(await getActor());
        const latest = await repo.byInstance(instanceId);
        if (!latest || latest.id !== id || latest.revision !== w.revision ||
            !(await allowed(latest)) || !eligible(latest)) return changed();
        if (state.state === "running") return { id, changed: false };
        if (state.state !== "exited" || !state.canStart) return changed();
        try {
          return { id, changed: await cluster.start(instanceId, target.providerId) };
        } catch (error) {
          if (error instanceof ClusterError && [409, 410].includes(error.status)) return changed();
          if (error instanceof ClusterError && error.status === 404)
            throw new WorkspaceError(502, "Cluster lacks start", "SANDBOX_CLUSTER_INCOMPATIBLE");
          throw error;
        }
      });
    },
    async readiness(actor: Actor, id: string, instanceId: string) {
      checkAccess(actor);
      const { target } = await current(id, instanceId);
      return { id, ready: await cluster.ready(instanceId, target.providerId) };
    },
  };
}
