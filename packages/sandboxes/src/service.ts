import { type Actor, type createIdentityModule } from "@mothership/identity";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sandbox } from "../db/schema";
import { ClusterError, type Allocation, type Cluster } from "./cluster";

export interface SandboxDependencies {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "membership" | "activeMember" | "requireOrg" | "actor">;
  cluster: Cluster;
  image: string;
  persistent: boolean;
}
export class WorkspaceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
type Workspace = typeof sandbox.$inferSelect;
export const present = ({ id, memberId, image, state, expiresAt, updatedAt, persistent }: Workspace) => ({
  id, memberId, image, state, expiresAt, updatedAt, persistent,
});

/** Owns logical workspaces and durable Cluster allocation attempts. */
export function createWorkspaceService({ db, identity, cluster, image, persistent }: SandboxDependencies) {
  const read = async (id: string, organizationId: string) =>
    (await db.select().from(sandbox).where(and(eq(sandbox.id, id), eq(sandbox.organizationId, organizationId))))[0];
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
    return (await db.update(sandbox).set({
      state, providerId: allocation.providerId, expiresAt: allocation.expiresAt, updatedAt: new Date(),
    }).where(and(eq(sandbox.id, row.id), eq(sandbox.instanceId, row.instanceId), eq(sandbox.state, row.state))).returning())[0] ??
      (await read(row.id, row.organizationId)) ?? row;
  };
  const reconcile = async (row: Workspace) => {
    if (!row.instanceId || !["starting", "ready", "stopping"].includes(row.state)) return row;
    if (row.state === "stopping") {
      if (!(await cluster.remove(row.instanceId))) return row;
      return (await db.update(sandbox).set({ state: "stopped", updatedAt: new Date() })
        .where(and(eq(sandbox.id, row.id), eq(sandbox.instanceId, row.instanceId), eq(sandbox.state, "stopping")))
        .returning())[0] ?? row;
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
      const rows = await db.select().from(sandbox).where(and(
        eq(sandbox.persistent, true), inArray(sandbox.state, ["starting", "ready", "stopping"]),
        after ? gt(sandbox.id, after) : undefined,
      )).orderBy(sandbox.id).limit(32);
      let failed = 0;
      for (const original of rows) {
        try {
          if (original.state === "stopping") { await reconcile(original); continue; }
          if (await identity.activeMember(original.organizationId, original.memberId)) continue;
          const row = original.state === "starting" ? await reconcile(original) : original;
          if (row.state !== "ready" || !row.instanceId) continue;
          const [stopping] = await db.update(sandbox).set({ state: "stopping", updatedAt: new Date() })
            .where(and(eq(sandbox.id, row.id), eq(sandbox.instanceId, row.instanceId), eq(sandbox.state, row.state))).returning();
          if (stopping) await reconcile(stopping);
        } catch { failed++; }
      }
      return { after: rows.length === 32 ? rows.at(-1)?.id : undefined, failed };
    },
    /** Retrieves status without granting access to a member session. */
    async adminTarget(actor: Actor, orgId: string, id: string) {
      const row = await reconcile(await authorized(actor, orgId, id, true));
      return { workspace: present(row), target: liveTarget(row) };
    },
    /** Resolves a verified instance credential to its current organization and member. */
    async runtimeScope(instanceId: string) {
      const [row] = await db.select().from(sandbox).where(eq(sandbox.instanceId, instanceId));
      if (!row || !["starting", "ready"].includes(row.state) ||
        (row.expiresAt && row.expiresAt <= new Date()) || (row.state === "ready" && !row.expiresAt) ||
        !(await identity.activeMember(row.organizationId, row.memberId))) return null;
      return { organizationId: row.organizationId, memberId: row.memberId };
    },
    async list(actor: Actor, orgId: string) {
      await identity.requireOrg(actor, orgId, true);
      return db.select().from(sandbox).where(eq(sandbox.organizationId, orgId));
    },
    async assign(actor: Actor, orgId: string, memberId: string) {
      const org = await identity.requireOrg(actor, orgId, true);
      if (!org.active) throw new WorkspaceError(409, "Organization is suspended");
      const assignee = await identity.activeMember(orgId, memberId);
      if (!assignee) throw new WorkspaceError(404, "Active member not found");
      const [row] = await db.insert(sandbox).values({ organizationId: orgId, memberId, image, persistent })
        .onConflictDoNothing().returning();
      return row ?? (await db.select().from(sandbox).where(and(eq(sandbox.organizationId, orgId), eq(sandbox.memberId, memberId))))[0]!;
    },
    async mine(actor: Actor, orgId: string) {
      await identity.requireOrg(actor, orgId);
      const access = await identity.membership(orgId, actor.userId);
      if (!access) return null;
      const [row] = await db.select().from(sandbox).where(and(eq(sandbox.organizationId, orgId), eq(sandbox.memberId, access.id)));
      return row ? reconcile(row) : null;
    },
    async get(actor: Actor, orgId: string, id: string) { return reconcile(await authorized(actor, orgId, id)); },
    async start(actor: Actor, orgId: string, id: string) {
      const row = await authorized(actor, orgId, id);
      if (!(await identity.activeMember(orgId, row.memberId))) throw new WorkspaceError(409, "Member is suspended");
      if (!["assigned", "stopped", "expired", "failed"].includes(row.state)) return reconcile(row);
      const instanceId = crypto.randomUUID();
      const [pending] = await db.update(sandbox).set({
        instanceId, providerId: null, state: "starting", expiresAt: null, updatedAt: new Date(),
      }).where(and(eq(sandbox.id, id), eq(sandbox.state, row.state), row.instanceId ? eq(sandbox.instanceId, row.instanceId) : isNull(sandbox.instanceId))).returning();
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
      const [stopping] = await db.update(sandbox).set({ state: "stopping", updatedAt: new Date() })
        .where(and(eq(sandbox.id, id), eq(sandbox.instanceId, row.instanceId), eq(sandbox.state, row.state))).returning();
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
