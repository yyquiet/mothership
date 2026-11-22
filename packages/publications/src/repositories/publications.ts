import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { publicationEvent, resource, version } from "../../db/schema";
import { PublicationError, type Audience, type PublicationDependencies, type Published, type Resource, type ResourceScope, type Version } from "../types";

/** Stores versioned definitions; each feature validates its own definition before writing it. */
export function createPublicationRepository<T>({ db, kind }: Pick<PublicationDependencies, "db"> & { kind: Resource["kind"] }) {
  const matches = (orgId: string) => and(eq(resource.organizationId, orgId), eq(resource.kind, kind));
  const lock = async (tx: PostgresJsDatabase, orgId: string, id: string) => {
    const [found] = await tx.select().from(resource).where(and(matches(orgId), eq(resource.id, id))).for("update");
    if (!found) throw new PublicationError(404, "Resource not found");
    return found;
  };
  const event = (tx: PostgresJsDatabase, userId: string, resourceId: string,
    operation: typeof publicationEvent.$inferInsert.operation, versionId?: string) =>
    tx.insert(publicationEvent).values({ userId, resourceId, operation, versionId });
  const typed = (row: typeof version.$inferSelect): Version<T> => ({ ...row, definition: row.definition as T });
  const visibleTo = (scope: ResourceScope) =>
    and(matches(scope.organizationId), sql`(${resource.audience} is null or ${resource.audience} @> ${JSON.stringify([scope.memberId])}::jsonb)`);
  return {
    async get(orgId: string, id: string) {
      const [entry] = await db.select().from(resource).where(and(matches(orgId), eq(resource.id, id)));
      return entry ?? null;
    },
    async list(orgId: string) {
      const entries = await db.select().from(resource).where(matches(orgId)).orderBy(desc(resource.updatedAt));
      if (entries.length === 0) return [];
      const versions = await db.select().from(version).where(inArray(version.resourceId, entries.map(({ id }) => id)))
        .orderBy(desc(version.number));
      return entries.map((entry) => ({ ...entry, versions: versions.filter((row) => row.resourceId === entry.id).map(typed) }));
    },
    async create(userId: string, orgId: string, input: { key: string; name: string; audience: Audience; definition: T }) {
      return db.transaction(async (tx) => {
        const [entry] = await tx.insert(resource).values({
          organizationId: orgId, kind, key: input.key, name: input.name, audience: input.audience,
        }).onConflictDoNothing().returning();
        if (!entry) throw new PublicationError(409, "Resource key already exists");
        const [initial] = await tx.insert(version).values({ resourceId: entry.id, number: 1, definition: input.definition }).returning();
        await event(tx, userId, entry.id, "publish", initial!.id);
        return { ...entry, versions: [typed(initial!)] };
      });
    },
    async publish(userId: string, orgId: string, id: string, definition: T, name?: string) {
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const [latest] = await tx.select({ number: version.number }).from(version)
          .where(eq(version.resourceId, id)).orderBy(desc(version.number)).limit(1);
        const [next] = await tx.insert(version).values({ resourceId: id, number: latest!.number + 1, definition }).returning();
        await tx.update(resource).set({ name, updatedAt: new Date() }).where(eq(resource.id, id));
        await event(tx, userId, id, "publish", next!.id);
        return typed(next!);
      });
    },
    async setAudience(userId: string, orgId: string, id: string, audience: Audience) {
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const [updated] = await tx.update(resource).set({ audience, updatedAt: new Date() }).where(eq(resource.id, id)).returning();
        await event(tx, userId, id, "audience");
        return updated!;
      });
    },
    async withdraw(userId: string, orgId: string, id: string, versionId: string) {
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const [withdrawn] = await tx.update(version).set({ withdrawnAt: sql`coalesce(${version.withdrawnAt}, now())` })
          .where(and(eq(version.id, versionId), eq(version.resourceId, id))).returning();
        if (!withdrawn) throw new PublicationError(404, "Version not found");
        await tx.update(resource).set({ updatedAt: new Date() }).where(eq(resource.id, id));
        await event(tx, userId, id, "withdraw", withdrawn.id);
        return typed(withdrawn);
      });
    },
    /** Reactivates the original version and records only actual state changes. */
    async restore(userId: string, orgId: string, id: string, versionId: string) {
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const target = and(eq(version.id, versionId), eq(version.resourceId, id));
        const [entry] = await tx.select().from(version).where(target);
        if (!entry) throw new PublicationError(404, "Version not found");
        if (entry.withdrawnAt === null) return typed(entry);
        const [restored] = await tx.update(version).set({ withdrawnAt: null }).where(target).returning();
        await tx.update(resource).set({ updatedAt: new Date() }).where(eq(resource.id, id));
        await event(tx, userId, id, "restore", entry.id);
        return typed(restored!);
      });
    },
    async history(orgId: string, id: string) {
      const [entry] = await db.select({ id: resource.id }).from(resource).where(and(matches(orgId), eq(resource.id, id)));
      if (!entry) throw new PublicationError(404, "Resource not found");
      return db.select().from(publicationEvent).where(eq(publicationEvent.resourceId, id))
        .orderBy(desc(publicationEvent.at)).limit(100);
    },
    /** Looks up an active definition in one organization for authorized management operations. */
    async published(organizationId: string, versionId: string): Promise<Published<T> | null> {
      const [row] = await db.select({ resource, version }).from(resource)
        .innerJoin(version, eq(version.resourceId, resource.id))
        .where(and(matches(organizationId), eq(version.id, versionId)));
      return row && !row.version.withdrawnAt ? { resource: row.resource, version: typed(row.version) } : null;
    },
    /** Returns a pinned version if the authenticated member currently has access. */
    async visible(scope: ResourceScope, versionId: string): Promise<Published<T> | null> {
      const [row] = await db.select({ resource, version }).from(resource)
        .innerJoin(version, eq(version.resourceId, resource.id))
        .where(and(visibleTo(scope), eq(version.id, versionId)));
      return row && !row.version.withdrawnAt ? { resource: row.resource, version: typed(row.version) } : null;
    },
    /** Enumerates unwithdrawn authorized versions for a version-aware client such as the preset registry. */
    async publishedTo(scope: ResourceScope): Promise<Published<T>[]> {
      const rows = await db.select({ resource, version }).from(resource)
        .innerJoin(version, eq(version.resourceId, resource.id)).where(visibleTo(scope))
        .orderBy(resource.id, desc(version.number));
      return rows.flatMap((row) => row.version.withdrawnAt ? [] : [{ resource: row.resource, version: typed(row.version) }]);
    },
    /** Uses the latest publication per resource. Withdrawing it never silently rolls back to an older version. */
    async current(scope: ResourceScope): Promise<Published<T>[]> {
      const rows = await db.selectDistinctOn([resource.id], { resource, version }).from(resource)
        .innerJoin(version, eq(version.resourceId, resource.id)).where(visibleTo(scope))
        .orderBy(resource.id, desc(version.number));
      return rows.flatMap((row) => row.version.withdrawnAt ? [] : [{ resource: row.resource, version: typed(row.version) }]);
    },
  };
}
