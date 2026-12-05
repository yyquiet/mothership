import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import { member, organization, session, user } from "../../db/schema";

/** Changes only the account or membership flag under test in an isolated workbench database. */
export function workbenchIdentityFixture(db: PostgresJsDatabase) {
  return {
    memberActive: (id: string, active: boolean) => db.update(member).set({ active }).where(eq(member.id, id)),
    accountActive: (id: string, active: boolean) => db.update(user).set({ active }).where(eq(user.id, id)),
    async withReplacedSession(id: string, inspect: (tx: PostgresJsDatabase) => Promise<void>) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`savepoint replacement`);
        await tx.update(session).set({ token: crypto.randomUUID() }).where(eq(session.id, id));
        await inspect(tx);
        await tx.execute(sql`rollback to savepoint replacement`);
      });
    },
    async withOrganizationLock(id: string, inspect: () => Promise<void>) {
      await db.transaction(async (tx) => {
        await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, id)).for("update");
        await inspect();
      });
    },
  };
}
