import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { directorySource as source, directoryRelation as relation, resourcePolicy as binding, policyEvent,
  type DirectoryPolicy, type DirectorySubject } from "../../db/directory";

type Database = PostgresJsDatabase;
type Source = typeof source.$inferSelect;
/** Trusted host record. Identity and generation are never accepted from a snapshot. */
export type DirectoryActivation = {
  id: string; name?: string; digest: string; configRevision?: number | string; generation: string | number;
  directory?: boolean; knowledgePolicy?: boolean;
};

/** Replace all active providers inside the host activation transaction, including an empty safe-mode set. */
export async function syncDirectorySources(tx: Database, active: readonly DirectoryActivation[]) {
  await tx.update(source).set({ active: false, knowledgePolicy: false });
  for (const item of active) {
    if (!item.directory) continue;
    const { id, digest } = item;
    const fields = { name: item.name ?? id, digest, configRevision: String(item.configRevision ?? 0),
      generation: String(item.generation), active: true, knowledgePolicy: item.knowledgePolicy === true };
    await tx.insert(source).values({ id, ...fields }).onConflictDoUpdate({ target: source.id, set: fields });
  }
}

/** The policy owner only relies on a snapshot from the exact confirmed provider and configuration. */
export const availableSnapshot = sql<boolean>`${source.active} and not ${source.frozen}
  and ${source.expiresAt} > statement_timestamp()
  and ${source.snapshotDigest} = ${source.digest} and ${source.snapshotConfig} = ${source.configRevision}`;

/** Excludes suspended accounts until a newer complete snapshot explicitly confirms them. */
export async function revokeDirectoryUser(tx: Database, userId: string) {
  await tx.delete(relation).where(eq(relation.userId, userId));
}

/** Correlates active projections and audit records without accessing any identity or publication tables. */
export function directoryRepository(db: Database) {
  return {
    sources: () => db.select({ source, available: availableSnapshot }).from(source).orderBy(source.id).for("share"),
    async lock(id: string) {
      return (await db.select().from(source).where(eq(source.id, id)).for("update"))[0];
    },
    freeze: (id: string) => db.update(source).set({ frozen: true }).where(eq(source.id, id)),
    async publish(current: Source, snapshot: { revision: number; expiresAt: Date; snapshotHash: string; subjects: DirectorySubject[] },
      rows: Omit<typeof relation.$inferInsert, "sourceId">[]) {
      await db.delete(relation).where(eq(relation.sourceId, current.id));
      for (let i = 0; i < rows.length; i += 3000) {
        await db.insert(relation).values(rows.slice(i, i + 3000).map(row => ({ ...row, sourceId: current.id })));
      }
      await db.update(source).set({ ...snapshot, snapshotDigest: current.digest, snapshotConfig: current.configRevision,
        syncedAt: new Date(), frozen: false }).where(eq(source.id, current.id));
    },
    userRelations: (userId: string) => db.select().from(relation).where(eq(relation.userId, userId)),
    async memberGenerations(policy: DirectoryPolicy) {
      const rows = await db.select({ generation: relation.generation }).from(relation).where(and(
        eq(relation.sourceId, policy.sourceId), eq(relation.kind, policy.kind), eq(relation.externalId, policy.externalId)));
      return new Set(rows.map(row => row.generation));
    },
    async boundResources() {
      return db.select({ id: binding.resourceId, policy: binding.policy }).from(binding).where(isNotNull(binding.policy));
    },
    async binding(id: string) {
      return (await db.select().from(binding).where(eq(binding.resourceId, id)))[0];
    },
    /** Only for the resource owner's deletion transaction. Policy events remain available for audit. */
    retire: (resourceId: string) => db.delete(binding).where(eq(binding.resourceId, resourceId)),
    bind: (resourceId: string, policy: DirectoryPolicy | null, revision: number) =>
      db.insert(binding).values({ resourceId, policy, revision }).onConflictDoUpdate({
        target: [binding.kind, binding.resourceId, binding.action], set: { policy, revision },
      }),
    async audit(event: typeof policyEvent.$inferInsert) {
      return (await db.insert(policyEvent).values(event).returning({ id: policyEvent.id }))[0]!.id;
    },
    async matchesPreview(id: string, actorId: string, resourceId: string, fingerprint: string) {
      return (await db.select({ id: policyEvent.id }).from(policyEvent).where(and(
        eq(policyEvent.id, id), eq(policyEvent.actorId, actorId), eq(policyEvent.resourceId, resourceId),
        eq(policyEvent.operation, "preview"), eq(policyEvent.fingerprint, fingerprint),
      ))).length > 0;
    },
  };
}
