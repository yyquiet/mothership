import { and, eq } from "drizzle-orm";
import type { PublicationDependencies } from "@mothership/publications";
import { modelGrant } from "../../db/schema";

/** Stores the platform's assignments of gateway aliases to organizations. */
export function createModelGrants(db: PublicationDependencies["db"]) {
  return {
    list: (organizationId: string) => db.select().from(modelGrant).where(eq(modelGrant.organizationId, organizationId)),
    async has(organizationId: string, alias: string) {
      return !!(await db.select({ id: modelGrant.id }).from(modelGrant)
        .where(and(eq(modelGrant.organizationId, organizationId), eq(modelGrant.alias, alias))))[0];
    },
    async add(organizationId: string, alias: string) {
      return (await db.insert(modelGrant).values({ organizationId, alias }).onConflictDoNothing().returning())[0];
    },
    async remove(organizationId: string, id: string) {
      return (await db.delete(modelGrant).where(and(eq(modelGrant.id, id), eq(modelGrant.organizationId, organizationId))).returning())[0];
    },
  };
}
