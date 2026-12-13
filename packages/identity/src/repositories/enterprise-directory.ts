import { and, eq, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { enterpriseDirectory, member, organization, user } from "../../db/schema";

/** Locks current membership generations when projecting or previewing a snapshot. */
export function activeDirectoryMembers(db: PostgresJsDatabase, userIds?: string[]) {
  return db.select({ userId: member.userId, memberId: member.id, organizationId: member.organizationId, generation: member.generation,
    name: user.name, organization: organization.name }).from(member)
    .innerJoin(user, eq(user.id, member.userId)).innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.active, true), eq(user.active, true), eq(organization.active, true), isNull(member.removedAt),
      userIds ? inArray(user.id, userIds) : undefined))
    .orderBy(member.id).for("share");
}

/** Persist exactly what was confirmed, independently of the effective member projection. */
export async function storeEnterpriseSnapshot(db: PostgresJsDatabase, sourceId: string, snapshot: unknown, importedBy: string) {
  await db.insert(enterpriseDirectory).values({ sourceId, snapshot, importedBy })
    .onConflictDoUpdate({ target: enterpriseDirectory.sourceId, set: { snapshot, importedBy } });
}
