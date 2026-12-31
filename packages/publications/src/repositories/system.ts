import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { grantedTo, grantScope, readGrants, type GrantScope } from "@mothership/authorization/acl";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { systemPublicationEvent as event, systemResource as resource, systemVersion as version } from "../../db/schema";
import type { SystemPublication, SystemResource, SystemResourceEntry, SystemResourceKind, SystemVersion } from "../../contracts";

type ResourceRow = typeof resource.$inferSelect;
const enabledResource = and(isNull(resource.deletedAt), eq(resource.enabled, true));
const availableVersion = and(enabledResource, isNull(version.withdrawnAt));
function publicResource(row: ResourceRow, scope?: GrantScope): SystemResource<Date> {
  const { id, kind, key, name, enabled, revision, currentVersionId, updatedAt } = row;
  return { id, kind, key, name, enabled, revision, currentVersionId, updatedAt,
    ...(kind === "plugin" && { forceInstall: row.forceInstall }), ...(scope ?? { organizationIds: [] }) };
}

/** Stores platform resources, their immutable versions and publication history. */
export function createSystemPublicationRepository<Draft, Definition>(db: PostgresJsDatabase, kind: SystemResourceKind) {
  const matches = (id?: string, includeDeleted = false) => and(eq(resource.kind, kind), includeDeleted ? undefined : isNull(resource.deletedAt), id === undefined ? undefined : eq(resource.id, id));
  const typed = (row: typeof version.$inferSelect) => row as SystemVersion<Definition, Date>;
  return {
    async entries(id?: string, includeDeleted = false): Promise<SystemResourceEntry<Draft, Definition, Date>[]> {
      const rows = await db.select({ resource, version }).from(resource).leftJoin(version, eq(resource.id, version.resourceId))
        .where(matches(id, includeDeleted)).orderBy(asc(resource.key), asc(resource.id), desc(version.number));
      const grants = await readGrants(db, kind, [...new Set(rows.map(row => row.resource.id))]);
      const entries = new Map<string, SystemResourceEntry<Draft, Definition, Date>>();
      for (const row of rows) {
        let entry = entries.get(row.resource.id);
        if (!entry) {
          entry = { ...publicResource(row.resource, grants.get(row.resource.id) ?? grantScope()), draft: row.resource.draft as SystemResourceEntry<Draft, Definition, Date>["draft"], versions: [] };
          entries.set(entry.id, entry);
        }
        if (row.version) entry.versions.push(typed(row.version));
      }
      return [...entries.values()];
    },
    async deletionState(id: string) {
      return (await db.select({ deletedAt: resource.deletedAt }).from(resource).where(matches(id, true)))[0] ?? null;
    },
    async keyExists(key: string) {
      return (await db.select({ id: resource.id }).from(resource).where(and(matches(), eq(resource.key, key))).limit(1)).length > 0;
    },
    add(input: Omit<typeof resource.$inferInsert, "kind">) {
      return db.insert(resource).values({ ...input, kind });
    },
    update(id: string, revision: number, fields: Partial<typeof resource.$inferInsert>) {
      return db.update(resource).set({ ...fields, revision: revision + 1, updatedAt: new Date() }).where(matches(id));
    },
    addVersion(input: SystemVersion<Definition, Date>) {
      return db.insert(version).values(input);
    },
    setWithdrawn(versionId: string, withdrawnAt: Date | null) {
      return db.update(version).set({ withdrawnAt }).where(eq(version.id, versionId));
    },
    event(input: typeof event.$inferInsert) {
      return db.insert(event).values(input);
    },
    async history(id: string) {
      const [found] = await db.select({ id: resource.id }).from(resource).where(and(eq(resource.kind, kind), eq(resource.id, id)));
      if (!found) return null;
      return db.select().from(event).where(eq(event.resourceId, id)).orderBy(desc(event.at), desc(event.id)).limit(100);
    },
    async versionOwner(versionId: string) {
      const [row] = await db.select({ resourceId: version.resourceId }).from(version).innerJoin(resource, eq(resource.id, version.resourceId))
        .where(and(matches(undefined, true), eq(version.id, versionId)));
      return row?.resourceId;
    },
    async published({ resourceId, versionId, current, organizationId, userId, member, includeWithdrawn, requiredOnly }: {
      requiredOnly?: boolean;
      resourceId?: string; versionId?: string; current?: boolean; organizationId?: string; userId?: string; member?: { id: string; generation: string }; includeWithdrawn?: boolean;
    }): Promise<SystemPublication<Definition, Date>[]> {
      const rows = await db.select({ resource, version }).from(resource).innerJoin(version, eq(resource.id, version.resourceId))
        .where(and(matches(resourceId, true), includeWithdrawn ? enabledResource : availableVersion,
          versionId === undefined ? undefined : eq(version.id, versionId),
          current ? eq(version.id, resource.currentVersionId) : undefined,
          requiredOnly ? eq(resource.forceInstall, true) : undefined,
          organizationId === undefined ? undefined : grantedTo(kind, resource.id, organizationId, userId, member)))
        .orderBy(asc(resource.key), asc(resource.id), desc(version.number));
      // Member projections deliberately omit recipient lists, even for a grant to that member.
      const grants = organizationId === undefined
        ? await readGrants(db, kind, [...new Set(rows.map(row => row.resource.id))]) : undefined;
      return rows.map((row) => ({ resource: publicResource(row.resource, grants?.get(row.resource.id)), version: typed(row.version) }));
    },
  };
}

/** Reads authorization metadata for a mixed set of system versions in one database snapshot. */
export async function readAuthorizedSystemVersions(db: PostgresJsDatabase, organizationId: string, userId: string, versionIds: readonly string[], member: { id: string; generation: string }) {
  return db.select({ versionId: version.id, resourceId: resource.id, kind: resource.kind, currentVersionId: resource.currentVersionId })
    .from(version).innerJoin(resource, eq(version.resourceId, resource.id))
    .where(and(inArray(version.id, versionIds), availableVersion, grantedTo(resource.kind, resource.id, organizationId, userId, member)));
}

/** Serializes policy checks and mutations across all system kinds, including dependency changes. */
export function systemPublicationTransaction<Output>(db: PostgresJsDatabase, run: (connection: PostgresJsDatabase) => Promise<Output>) {
  return db.transaction(async (connection) => {
    await connection.execute(sql`select pg_advisory_xact_lock(161605, 4)`);
    return run(connection);
  });
}
