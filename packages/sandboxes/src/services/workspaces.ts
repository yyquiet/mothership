import type { Actor } from "@mothership/identity";
import { ClusterError, type Allocation } from "../adapters/cluster";
import type { createWorkspaceRepository } from "../repositories/workspaces";
import { WorkspaceError, type SandboxDependencies, type Workspace } from "../types";

const batchSize = 32;

/** Excludes instance credentials and provider IDs from the workspace response. */
export const present = ({ id, memberId, image, state, expiresAt, updatedAt, persistent }: Workspace) => ({
  id, memberId, image, state, expiresAt, updatedAt, persistent,
});

/** Owns logical workspaces and durable Cluster allocation attempts. */
export function createWorkspaceService({ identity, cluster, image, persistent }: Omit<SandboxDependencies, "db">, repository: ReturnType<typeof createWorkspaceRepository>) {
  const { read } = repository;
  const authorized = async (actor: Actor, orgId: string, id: string, admin = false) => {
    const org = await identity.requireOrg(actor, orgId, admin);
    if (!org.active) throw new WorkspaceError(409, "Organization is suspended");
    const row = await read(id, orgId);
    const access = await identity.membership(orgId, actor.userId);
    if (!row || (!actor.platformAdmin && access?.role !== "admin" && access?.id !== row.memberId))
      throw new WorkspaceError(404, "Workspace not found");
    return row;
  };
  const apply = async (row: Workspace, allocation: Allocation | null) => {
    if (!row.instanceId || !allocation) return row;
    const state = allocation.state === "active" && allocation.providerId ? "ready"
      : allocation.state === "expired" ? "expired"
      : allocation.state === "released" ? "stopped"
      : allocation.state === "failed" ? "failed"
      : allocation.state === "releasing" ? "stopping" : "starting";
    return (await repository.updateIfCurrent(row, {
      state, providerId: allocation.providerId, expiresAt: allocation.expiresAt,
    })) ??
      (await read(row.id, row.organizationId)) ?? row;
  };
  const reconcile = async (row: Workspace) => {
    if (!row.instanceId || !["starting", "ready", "stopping"].includes(row.state)) return row;
    if (row.state === "stopping") {
      if (!(await cluster.remove(row.instanceId))) return row;
      return (await repository.updateIfCurrent(row, { state: "stopped" })) ?? row;
    }
    return apply(row, await cluster.get(row.instanceId));
  };
  const liveTarget = (row: Workspace) => row.state === "ready" && row.instanceId && row.providerId &&
    row.expiresAt && row.expiresAt > new Date()
    ? { instanceId: row.instanceId, providerId: row.providerId, expiresAt: row.expiresAt, memberId: row.memberId }
    : null;
  return {
    /** Releases verified-persistent workspaces after an organization or member loses access. */
    async reconcileSuspensions(after?: string) {
      const rows = await repository.suspensionCandidates(after, batchSize);
      let failed = 0;
      for (const original of rows) {
        try {
          if (original.state === "stopping") { await reconcile(original); continue; }
          if (await identity.activeMember(original.organizationId, original.memberId)) continue;
          const row = original.state === "starting" ? await reconcile(original) : original;
          if (row.state !== "ready" || !row.instanceId) continue;
          const stopping = await repository.updateIfCurrent(row, { state: "stopping" });
          if (stopping) await reconcile(stopping);
        } catch { failed++; }
      }
      return { after: rows.length === batchSize ? rows.at(-1)?.id : undefined, failed };
    },
    /** Retrieves status without granting access to a member session. */
    async adminTarget(actor: Actor, orgId: string, id: string) {
      const row = await reconcile(await authorized(actor, orgId, id, true));
      return { workspace: present(row), target: liveTarget(row) };
    },
    /** Resolves a verified instance credential to its current organization and member. */
    async runtimeScope(instanceId: string) {
      const row = await repository.byInstance(instanceId);
      if (!row || !["starting", "ready"].includes(row.state) ||
        (row.expiresAt && row.expiresAt <= new Date()) || (row.state === "ready" && !row.expiresAt) ||
        !(await identity.activeMember(row.organizationId, row.memberId))) return null;
      return { organizationId: row.organizationId, memberId: row.memberId };
    },
    async list(actor: Actor, orgId: string) {
      await identity.requireOrg(actor, orgId, true);
      return repository.list(orgId);
    },
    async assign(actor: Actor, orgId: string, memberId: string) {
      const org = await identity.requireOrg(actor, orgId, true);
      if (!org.active) throw new WorkspaceError(409, "Organization is suspended");
      const assignee = await identity.activeMember(orgId, memberId);
      if (!assignee) throw new WorkspaceError(404, "Active member not found");
      return repository.assign({ organizationId: orgId, memberId, image, persistent });
    },
    async mine(actor: Actor, orgId: string) {
      await identity.requireOrg(actor, orgId);
      const access = await identity.membership(orgId, actor.userId);
      if (!access) return null;
      const row = await repository.byMember(orgId, access.id);
      return row ? reconcile(row) : null;
    },
    async get(actor: Actor, orgId: string, id: string) { return reconcile(await authorized(actor, orgId, id)); },
    async start(actor: Actor, orgId: string, id: string) {
      const row = await authorized(actor, orgId, id);
      if (!(await identity.activeMember(orgId, row.memberId))) throw new WorkspaceError(409, "Member is suspended");
      if (!["assigned", "stopped", "expired", "failed"].includes(row.state)) return reconcile(row);
      const instanceId = crypto.randomUUID();
      const pending = await repository.updateIfCurrent(row, {
        instanceId, providerId: null, state: "starting", expiresAt: null,
      });
      if (!pending) return reconcile((await read(id, orgId)) ?? row);
      try {
        return apply(pending, await cluster.create({ instanceId, workspaceId: id, image: row.image, persistent: row.persistent }));
      } catch (error) {
        if (!(error instanceof ClusterError) || !error.definitive) return reconcile(pending).catch(() => pending);
        return apply(pending, { state: "failed", providerId: null, expiresAt: null });
      }
    },
    async stop(actor: Actor, orgId: string, id: string) {
      const row = await authorized(actor, orgId, id, true);
      if (!row.persistent) throw new WorkspaceError(409, "Persistent storage is not configured");
      if (!row.instanceId || row.state === "stopped") return row;
      if (row.state === "starting") throw new WorkspaceError(409, "Wait for the pending start to resolve");
      const stopping = await repository.updateIfCurrent(row, { state: "stopping" });
      return reconcile(stopping ?? (await read(id, orgId)) ?? row);
    },
    async ownedTarget(actor: Actor, orgId: string, id: string) {
      await identity.requireOrg(actor, orgId);
      const access = await identity.membership(orgId, actor.userId);
      const row = await read(id, orgId);
      return row && access?.id === row.memberId ? liveTarget(row) : null;
    },
  };
}
