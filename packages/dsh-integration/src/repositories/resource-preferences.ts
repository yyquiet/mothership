import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ResourceScope } from "@mothership/publications";
import { resourcePreference } from "../../db/schema";

/** Verified owner and stable workspace, independent of instance and device generations. */
export type DshPreferenceScope = ResourceScope & { workspaceSource: "cloud" | "local"; workspaceId: string };

/** Stores only personal loading choices; resource visibility is decided by the domain services. */
export function createResourcePreferenceRepository(db: PostgresJsDatabase) {
  const ownership = (scope: DshPreferenceScope) => and(eq(resourcePreference.organizationId, scope.organizationId),
    eq(resourcePreference.memberId, scope.memberId), eq(resourcePreference.workspaceSource, scope.workspaceSource),
    eq(resourcePreference.workspaceId, scope.workspaceId));
  return {
    async list(scope: DshPreferenceScope) {
      const rows = await db.select({ resourceId: resourcePreference.resourceId, enabled: resourcePreference.enabled,
        revision: resourcePreference.revision }).from(resourcePreference).where(ownership(scope));
      return new Map(rows.map(({ resourceId, ...preference }) => [resourceId, preference]));
    },
    /** The caller holds the workspace lock until both deletion and preference cleanup commit. */
    async clear(connection: PostgresJsDatabase, scope: DshPreferenceScope) {
      await connection.delete(resourcePreference).where(ownership(scope));
    },
    async set(connection: PostgresJsDatabase, scope: DshPreferenceScope, resourceId: string, enabled: boolean, revision: number) {
      const values = { ...scope, resourceId, enabled };
      const returning = { enabled: resourcePreference.enabled, revision: resourcePreference.revision };
      if (revision === 0) return (await connection.insert(resourcePreference).values(values)
        .onConflictDoNothing().returning(returning))[0];
      return (await connection.update(resourcePreference).set({ enabled, revision: sql`${resourcePreference.revision} + 1`, updatedAt: new Date() })
        .where(and(ownership(scope), eq(resourcePreference.resourceId, resourceId), eq(resourcePreference.revision, revision)))
        .returning(returning))[0];
    },
  };
}
