import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Elysia, t, type TSchema, type Static } from "elysia";
import { IdentityError, type Actor, type createIdentityModule } from "@mothership/identity";
import { publicationEvent, resource, version } from "../db/schema";

export { guardedUpstream } from "./upstream";

export type Audience = string[] | null;
export type ResourceScope = { organizationId: string; memberId: string };
export type ResourceAccess = (request: Request) => Promise<ResourceScope | null>;
export type PublicationDependencies = {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "actor" | "activeMember" | "requireOrg">;
};
type Resource = typeof resource.$inferSelect;
type Version<T> = Omit<typeof version.$inferSelect, "definition"> & { definition: T };
type Published<T> = { resource: Resource; version: Version<T> };

export class PublicationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Stores versioned definitions; each feature validates its own definition before writing it. */
export function createPublications<T>({ db, identity, kind }: PublicationDependencies & { kind: Resource["kind"] }) {
  const matches = (orgId: string) => and(eq(resource.organizationId, orgId), eq(resource.kind, kind));
  const allow = async (current: Actor, orgId: string) => {
    if (!(await identity.requireOrg(current, orgId, true)).active) throw new PublicationError(409, "Organization is suspended");
  };
  const audienceFor = async (orgId: string, ids: Audience) => {
    if (ids === null) return null;
    const distinct = [...new Set(ids)];
    const members = await Promise.all(distinct.map((id) => identity.activeMember(orgId, id)));
    if (members.some((member) => !member)) throw new PublicationError(422, "Audience must contain active members of the organization");
    return distinct;
  };
  const lock = async (tx: PostgresJsDatabase, orgId: string, id: string) => {
    const [found] = await tx.select().from(resource).where(and(matches(orgId), eq(resource.id, id))).for("update");
    if (!found) throw new PublicationError(404, "Resource not found");
    return found;
  };
  const event = (tx: PostgresJsDatabase, actor: Actor, resourceId: string,
    operation: typeof publicationEvent.$inferInsert.operation, versionId?: string) =>
    tx.insert(publicationEvent).values({ userId: actor.userId, resourceId, operation, versionId });
  const typed = (row: typeof version.$inferSelect): Version<T> => ({ ...row, definition: row.definition as T });
  const visibleTo = (scope: ResourceScope) =>
    and(matches(scope.organizationId), sql`(${resource.audience} is null or ${resource.audience} @> ${JSON.stringify([scope.memberId])}::jsonb)`);
  return {
    async get(actor: Actor, orgId: string, id: string) {
      await allow(actor, orgId);
      const [entry] = await db.select().from(resource).where(and(matches(orgId), eq(resource.id, id)));
      return entry ?? null;
    },
    async list(actor: Actor, orgId: string) {
      await allow(actor, orgId);
      const entries = await db.select().from(resource).where(matches(orgId)).orderBy(desc(resource.updatedAt));
      if (entries.length === 0) return [];
      const versions = await db.select().from(version).where(inArray(version.resourceId, entries.map(({ id }) => id)))
        .orderBy(desc(version.number));
      return entries.map((entry) => ({ ...entry, versions: versions.filter((row) => row.resourceId === entry.id).map(typed) }));
    },
    async create(actor: Actor, orgId: string, input: { key: string; name: string; audience: Audience; definition: T }) {
      await allow(actor, orgId);
      const audience = await audienceFor(orgId, input.audience);
      return db.transaction(async (tx) => {
        const [entry] = await tx.insert(resource).values({
          organizationId: orgId, kind, key: input.key, name: input.name, audience,
        }).onConflictDoNothing().returning();
        if (!entry) throw new PublicationError(409, "Resource key already exists");
        const [initial] = await tx.insert(version).values({ resourceId: entry.id, number: 1, definition: input.definition }).returning();
        await event(tx, actor, entry.id, "publish", initial!.id);
        return { ...entry, versions: [typed(initial!)] };
      });
    },
    async publish(actor: Actor, orgId: string, id: string, definition: T, name?: string) {
      await allow(actor, orgId);
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const [latest] = await tx.select({ number: version.number }).from(version)
          .where(eq(version.resourceId, id)).orderBy(desc(version.number)).limit(1);
        const [next] = await tx.insert(version).values({ resourceId: id, number: latest!.number + 1, definition }).returning();
        await tx.update(resource).set({ name, updatedAt: new Date() }).where(eq(resource.id, id));
        await event(tx, actor, id, "publish", next!.id);
        return typed(next!);
      });
    },
    async setAudience(actor: Actor, orgId: string, id: string, ids: Audience) {
      await allow(actor, orgId);
      const audience = await audienceFor(orgId, ids);
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const [updated] = await tx.update(resource).set({ audience, updatedAt: new Date() }).where(eq(resource.id, id)).returning();
        await event(tx, actor, id, "audience");
        return updated!;
      });
    },
    async withdraw(actor: Actor, orgId: string, id: string, versionId: string) {
      await allow(actor, orgId);
      return db.transaction(async (tx) => {
        await lock(tx, orgId, id);
        const [withdrawn] = await tx.update(version).set({ withdrawnAt: sql`coalesce(${version.withdrawnAt}, now())` })
          .where(and(eq(version.id, versionId), eq(version.resourceId, id))).returning();
        if (!withdrawn) throw new PublicationError(404, "Version not found");
        await tx.update(resource).set({ updatedAt: new Date() }).where(eq(resource.id, id));
        await event(tx, actor, id, "withdraw", withdrawn.id);
        return typed(withdrawn);
      });
    },
    async history(actor: Actor, orgId: string, id: string) {
      await allow(actor, orgId);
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

export const uuid = t.String({ format: "uuid" });
const name = t.String({ minLength: 1, maxLength: 120 });
const key = t.String({ pattern: "^[a-z][a-z0-9_-]{0,30}$" });
const audience = t.Nullable(t.Array(uuid, { maxItems: 100 }));
const org = t.Object({ organizationId: uuid });
const params = t.Object({ organizationId: uuid, id: uuid });
type DefinitionContext = { actor: Actor; organizationId: string; key?: string };

/** Builds the administration routes for one kind of enterprise resource. */
export function publicationRoutes<S extends TSchema>(options: PublicationDependencies & {
  kind: Resource["kind"]; path: string; schema: S;
  prepare?: (input: Static<S>, context: DefinitionContext) => Promise<Static<S>> | Static<S>;
}) {
  const { path, schema, identity } = options;
  const store = createPublications<Static<S>>(options);
  const actor = async (request: Request, orgId: string) => {
    // Authorize before feature validation, which may perform a connection probe.
    const current = await identity.actor(request.headers);
    if (!current) throw new PublicationError(401, "Sign in required");
    if (!(await identity.requireOrg(current, orgId, true)).active) throw new PublicationError(409, "Organization is suspended");
    return current;
  };
  const prepare = (input: Static<S>, context: DefinitionContext) => options.prepare?.(input, context) ?? input;
  const title = (input: string) => {
    const result = input.trim();
    if (!result) throw new PublicationError(422, "A name is required");
    return result;
  };
  const plugin = new Elysia({ name: `mothership.publication.${options.kind}` })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message });
    })
    .get(path, async ({ request, params }) => store.list(await actor(request, params.organizationId), params.organizationId), { params: org })
    .post(path, async ({ request, params: { organizationId }, body }) => {
      const current = await actor(request, organizationId);
      const input = body as { name: string; key: string; audience: Audience; definition: Static<S> };
      return store.create(current, organizationId, { ...input, name: title(input.name),
        definition: await prepare(input.definition, { actor: current, organizationId, key: input.key }) });
    }, { params: org, body: t.Object({ name, key, audience, definition: schema }) })
    .post(path + "/:id/versions", async ({ request, params: { organizationId, id }, body }) => {
      const current = await actor(request, organizationId);
      const input = body as { name: string; definition: Static<S> };
      const resource = await store.get(current, organizationId, id);
      if (!resource) throw new PublicationError(404, "Resource not found");
      return store.publish(current, organizationId, id,
        await prepare(input.definition, { actor: current, organizationId, key: resource.key }), title(input.name));
    }, { params, body: t.Object({ name, definition: schema }) })
    .patch(path + "/:id/audience", async ({ request, params: { organizationId, id }, body }) =>
      store.setAudience(await actor(request, organizationId), organizationId, id, body.audience), {
      params, body: t.Object({ audience }),
    })
    .get(path + "/:id/history", async ({ request, params: { organizationId, id } }) =>
      store.history(await actor(request, organizationId), organizationId, id), { params })
    .delete(path + "/:id/versions/:versionId", async ({ request, params: { organizationId, id, versionId } }) =>
      store.withdraw(await actor(request, organizationId), organizationId, id, versionId), {
      params: t.Object({ organizationId: uuid, id: uuid, versionId: uuid }),
    });
  return { plugin, store };
}
