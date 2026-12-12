import { and, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { invitation } from "../../db/schema";

/** Used by deployment sync only. Expired and consumed invitations retain their historical role key. */
export async function pendingInvitationRoleKeys(db: PostgresJsDatabase) {
  const pending = await db.selectDistinct({ role: invitation.role }).from(invitation).where(and(
    isNull(invitation.usedAt), isNull(invitation.revokedAt), isNotNull(invitation.role), gt(invitation.expiresAt, sql`now()`),
  ));
  return pending.map(row => row.role!);
}
