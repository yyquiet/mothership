import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { localOperations as ops, localOrigins as origins, localPairings as pairings, localWorkbenches as rows } from "../../db/schema";

export type Enrollment = typeof rows.$inferSelect;
export type Owner = Pick<Enrollment, "organizationId" | "memberId" | "membershipGeneration">;
export type PairingRow = typeof pairings.$inferSelect;
export type OperationRow = typeof ops.$inferSelect;

const openPair = and(isNull(pairings.redeemedAt), isNull(pairings.supersededAt));
const activeOperation = inArray(ops.status, ["queued", "dispatched"]);
const ownedBy = (o: Owner) => and(eq(rows.organizationId, o.organizationId), eq(rows.memberId, o.memberId), eq(rows.membershipGeneration, o.membershipGeneration));

/** Uses the caller's connection for all enrollment, origin and challenge changes. */
export function repository(db: PostgresJsDatabase) {
  return {
    list: (owner: Owner) => db.select().from(rows).where(and(ownedBy(owner), isNull(rows.revokedAt))).orderBy(asc(rows.createdAt), asc(rows.id)),
    async find(id: string, owner?: Owner, lock = false) {
      const query = db.select().from(rows).where(and(eq(rows.id, id), owner ? ownedBy(owner) : undefined));
      return (await (lock ? query.for("update") : query))[0];
    },
    async insert(input: typeof rows.$inferInsert) {
      return (await db.insert(rows).values(input).onConflictDoNothing({
        target: [rows.organizationId, rows.memberId, rows.membershipGeneration, rows.createKey],
      }).returning())[0];
    },
    async findCreation(owner: Owner, key: string) {
      return (await db.select().from(rows).where(and(ownedBy(owner), eq(rows.createKey, key))))[0];
    },
    async newestPairing(workbenchId: string) {
      return (await db.select().from(pairings).where(and(eq(pairings.workbenchId, workbenchId), openPair))
        .orderBy(sql`${pairings.issuedAt} desc`, sql`${pairings.id} desc`).limit(1))[0];
    },
    async pairForIssue(workbenchId: string, key: string | null) {
      return (await db.select().from(pairings).where(and(eq(pairings.workbenchId, workbenchId),
        key ? eq(pairings.issueKey, key) : isNull(pairings.issueKey))))[0];
    },
    async pairById(workbenchId: string, pairingId: string) {
      return (await db.select().from(pairings).where(and(eq(pairings.workbenchId, workbenchId), eq(pairings.id, pairingId))))[0];
    },
    async issue(input: typeof pairings.$inferInsert) {
      return (await db.insert(pairings).values(input).returning())[0]!;
    },
    supersede: (id: string, at: Date) => db.update(pairings).set({ supersededAt: at })
      .where(and(eq(pairings.workbenchId, id), openPair)),
    consume: (id: string, at: Date, redemptionId: string, keyFingerprint: Buffer) => db.update(pairings)
      .set({ redeemedAt: at, redemptionId, keyFingerprint }).where(eq(pairings.id, id)),
    async origin(id: string) {
      return (await db.select().from(origins).where(and(eq(origins.id, id), isNull(origins.retiredAt))))[0];
    },
    async activeOrigin(id: string, bindingGeneration: number) {
      return (await db.select().from(origins).where(and(eq(origins.workbenchId, id),
        eq(origins.bindingGeneration, bindingGeneration), isNull(origins.retiredAt))))[0];
    },
    retire: (id: string, at: Date) => db.update(origins).set({ retiredAt: at })
      .where(and(eq(origins.workbenchId, id), isNull(origins.retiredAt))),
    async bind(row: Enrollment, pairing: PairingRow, devicePublicKey: Buffer, at: Date) {
      const next = row.bindingGeneration + 1;
      await db.update(rows).set({ bindingGeneration: next, credentialEpoch: crypto.randomUUID(),
        boundOS: pairing.targetOS, devicePublicKey, updatedAt: at, lastSeenAt: null }).where(eq(rows.id, row.id));
      return (await db.insert(origins).values({ workbenchId: row.id, bindingGeneration: next, createdAt: at }).returning())[0]!;
    },
    async touch(binding: { workspaceId: string; bindingGeneration: number; credentialEpoch: string }, at: Date) {
      const [row] = await db.update(rows).set({ lastSeenAt: sql`greatest(${rows.lastSeenAt}, ${at.toISOString()}::timestamptz)` })
        .where(and(eq(rows.id, binding.workspaceId), eq(rows.bindingGeneration, binding.bindingGeneration),
          eq(rows.credentialEpoch, binding.credentialEpoch), isNull(rows.revokedAt))).returning({ id: rows.id });
      return !!row;
    },
    async revoke(id: string, at: Date, permanent: boolean) {
      await db.update(rows).set({ credentialEpoch: crypto.randomUUID(), updatedAt: at, ...(permanent ? {
        revokedAt: at, bindingGeneration: sql`${rows.bindingGeneration} + 1`, devicePublicKey: null, boundOS: null,
      } : {}) }).where(eq(rows.id, id));
      await db.update(pairings).set({ supersededAt: at }).where(and(eq(pairings.workbenchId, id), openPair));
      if (permanent) await db.update(origins).set({ retiredAt: at }).where(and(eq(origins.workbenchId, id), isNull(origins.retiredAt)));
      await db.update(ops).set({ status: "failed", errorCode: "ACCESS_REVOKED", finishedAt: at }).where(and(eq(ops.workbenchId, id), activeOperation));
    },
    lockEnrollments: (organizationId: string, memberId?: string) => db.select({ id: rows.id, memberId: rows.memberId, credentialEpoch: rows.credentialEpoch }).from(rows).where(and(
      eq(rows.organizationId, organizationId), memberId ? eq(rows.memberId, memberId) : undefined, isNull(rows.revokedAt),
    )).orderBy(asc(rows.id)).for("update"),
  };
}
