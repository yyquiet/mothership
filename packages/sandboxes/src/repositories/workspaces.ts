import { and, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { MemberLifecycle } from "@mothership/identity";
import { sandbox } from "../../db/schema";
import { WorkspaceError, type SandboxDependencies, type Workspace } from "../types";

/** The identity package calls this inside the authorized, organization-locked membership transaction. */
export const planMemberWorkspaces: MemberLifecycle = async (tx, orgId, memberId, action) => {
  await tx
    .update(sandbox)
    .set({
      operation: action,
      retained: action === "retain" ? true : sandbox.retained,
      error: null,
      revision: sql`${sandbox.revision}+1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(sandbox.organizationId, orgId),
        eq(sandbox.memberId, memberId),
        action === "delete" ? undefined : or(isNull(sandbox.operation), ne(sandbox.operation, "delete")),
        action === "stop" ? or(isNull(sandbox.operation), ne(sandbox.operation, "retain")) : undefined,
      ),
    );
};

/** A session lock spans separate committed intent writes and Cluster calls without opening a SQL transaction. */
export function createRuntimeLock(db: SandboxDependencies["db"]) {
  let tail = Promise.resolve();
  return function exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = tail.then(async () => {
      const session = await db.$client.reserve();
      try {
        const [lock] = await session`select pg_try_advisory_lock(946270, 1) as ok`;
        if (!lock?.ok) throw new WorkspaceError(409, "资源正在处理其他操作，请重试。", "SANDBOX_RESOURCE_BUSY");
        try {
          return await run();
        } finally {
          await session`select pg_advisory_unlock(946270, 1)`;
        }
      } finally {
        session.release();
      }
    });
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}

/** Reads logical ownership and uses a durable revision for every lifecycle transition. */
export function createWorkspaceRepository(db: PostgresJsDatabase, onWorkspaceDeleted?: SandboxDependencies["onWorkspaceDeleted"]) {
  const byMember = async (org: string, id: string) =>
    (
      await db
        .select()
        .from(sandbox)
        .where(and(eq(sandbox.organizationId, org), eq(sandbox.memberId, id)))
    )[0];
  return {
    byMember,
    async read(id: string, org: string) {
      return (
        await db
          .select()
          .from(sandbox)
          .where(and(eq(sandbox.id, id), eq(sandbox.organizationId, org)))
      )[0];
    },
    async lockOwner(id: string, organizationId: string, memberId: string) {
      const [row] = await db.select({ operation: sandbox.operation, cleanup: sandbox.cleanup }).from(sandbox)
        .where(and(eq(sandbox.id, id), eq(sandbox.organizationId, organizationId), eq(sandbox.memberId, memberId)))
        .for("share", { noWait: true });
      return !!row && row.operation !== "delete" && !row.cleanup;
    },
    /** Pins the current workspace binding during a caller's authorization transaction. */
    async lockTarget(id: string, organizationId: string, memberId: string, instanceId: string) {
      const [row] = await db
        .select()
        .from(sandbox)
        .where(
          and(
            eq(sandbox.id, id),
            eq(sandbox.organizationId, organizationId),
            eq(sandbox.memberId, memberId),
            eq(sandbox.instanceId, instanceId),
          ),
        )
        .for("share", { noWait: true });
      return row;
    },
    async byInstance(id: string) {
      return (await db.select().from(sandbox).where(eq(sandbox.instanceId, id)))[0];
    },
    list: (org: string) => db.select().from(sandbox).where(eq(sandbox.organizationId, org)),
    onNode: (id: string) => db.select().from(sandbox).where(eq(sandbox.nodeId, id)),
    inPool: (id: string) => db.select({ id: sandbox.id }).from(sandbox).where(eq(sandbox.poolId, id)).limit(1),
    async assign(input: typeof sandbox.$inferInsert) {
      return (await db.insert(sandbox).values(input).returning())[0]!;
    },
    async update(row: Workspace, patch: Partial<typeof sandbox.$inferInsert>) {
      const [next] = await db
        .update(sandbox)
        .set({ ...patch, revision: row.revision + 1, updatedAt: new Date() })
        .where(and(eq(sandbox.id, row.id), eq(sandbox.revision, row.revision)))
        .returning();
      if (!next) throw new WorkspaceError(409, "工作台状态已变更，请刷新后再试。", "SANDBOX_STATE_CHANGED");
      return next;
    },
    /** A definitive rejection belongs to its instance attempt, even if identity has since replaced its intent. */
    async rejectAttempt(row: Workspace, message: string) {
      const [next] = await db
        .update(sandbox)
        .set({
          instanceId: null,
          providerId: null,
          createPending: false,
          createLeaseSeconds: null,
          state: "failed",
          revision: sql`${sandbox.revision}+1`,
          updatedAt: new Date(),
          error: sql`case when ${sandbox.operation} in ('start','restart') then ${message} else null end`,
        })
        .where(and(eq(sandbox.id, row.id), eq(sandbox.instanceId, row.instanceId!), eq(sandbox.createPending, true)))
        .returning();
      return next;
    },
    async erase(row: Workspace) {
      await db.transaction(async tx => {
        const [removed] = await tx
          .delete(sandbox)
          .where(and(eq(sandbox.id, row.id), eq(sandbox.revision, row.revision), eq(sandbox.operation, "delete")))
          .returning({ id: sandbox.id });
        if (!removed) throw new WorkspaceError(409, "工作台状态已变更，请刷新后再试。", "SANDBOX_STATE_CHANGED");
        await onWorkspaceDeleted?.(tx, { organizationId: row.organizationId, memberId: row.memberId, workspaceId: row.id });
      });
    },
    candidates(after?: string) {
      return db
        .select()
        .from(sandbox)
        .where(
          and(
            after ? gt(sandbox.id, after) : undefined,
            or(
              isNotNull(sandbox.operation),
              isNotNull(sandbox.releasedHistory),
              and(eq(sandbox.state, "stopped"), eq(sandbox.persistent, true), isNotNull(sandbox.instanceId), isNotNull(sandbox.providerId)),
              inArray(sandbox.state, ["ready", "starting", "stopping"]),
              and(
                ne(sandbox.state, "expired"),
                or(sql`${sandbox.expiresAt} <= now()`, sql`${sandbox.nativeExpiresAt} <= now()`),
              ),
            ),
          ),
        )
        .orderBy(sandbox.id)
        .limit(32);
    },
  };
}

export type Workspaces = ReturnType<typeof createWorkspaceRepository>;
