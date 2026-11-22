import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { sandbox } from "../../db/schema";
import type { SandboxDependencies, Workspace } from "../types";

type Assignment = Pick<Workspace, "organizationId" | "memberId" | "image" | "persistent">;
type AllocationPatch = Partial<Pick<Workspace, "state" | "instanceId" | "providerId" | "expiresAt">>;

/** Persists a workspace and updates its allocation only if the previous attempt is still current. */
export function createWorkspaceRepository(db: SandboxDependencies["db"]) {
  const byMember = async (organizationId: string, memberId: string) =>
    (await db.select().from(sandbox).where(and(eq(sandbox.organizationId, organizationId), eq(sandbox.memberId, memberId))))[0];
  return {
    byMember,
    async read(id: string, organizationId: string) {
      return (await db.select().from(sandbox).where(and(eq(sandbox.id, id), eq(sandbox.organizationId, organizationId))))[0];
    },
    async byInstance(instanceId: string) {
      return (await db.select().from(sandbox).where(eq(sandbox.instanceId, instanceId)))[0];
    },
    list: (organizationId: string) => db.select().from(sandbox).where(eq(sandbox.organizationId, organizationId)),
    async assign(input: Assignment) {
      const [inserted] = await db.insert(sandbox).values(input).onConflictDoNothing().returning();
      return inserted ?? (await byMember(input.organizationId, input.memberId))!;
    },
    async updateIfCurrent(row: Workspace, patch: AllocationPatch) {
      return (await db.update(sandbox).set({ ...patch, updatedAt: new Date() })
        .where(and(eq(sandbox.id, row.id), eq(sandbox.state, row.state),
          row.instanceId ? eq(sandbox.instanceId, row.instanceId) : isNull(sandbox.instanceId))).returning())[0];
    },
    suspensionCandidates(after: string | undefined, limit: number) {
      return db.select().from(sandbox).where(and(
        eq(sandbox.persistent, true), inArray(sandbox.state, ["starting", "ready", "stopping"]),
        after ? gt(sandbox.id, after) : undefined,
      )).orderBy(sandbox.id).limit(limit);
    },
  };
}
