import { and, eq, inArray, or, sql, type SQLWrapper } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { resourceGrant as grant } from "../db/grants";

/** null covers current and future active organizations. Direct users are independent. */
export interface GrantScope {
  organizationIds: string[] | null;
  userIds: string[];
}

/** Empty grants default to no access. */
export function grantScope(): GrantScope {
  return { organizationIds: [], userIds: [] };
}

/** Correlated predicate for use before ordering, counting or paginating a resource query. */
export function grantedTo(kind: string | SQLWrapper, id: SQLWrapper, organizationId: string, userId?: string) {
  const subject = or(
    eq(grant.subjectType, "all_organizations"),
    and(eq(grant.subjectType, "organization"), eq(grant.subjectId, organizationId)),
    userId ? and(eq(grant.subjectType, "user"), eq(grant.subjectId, userId)) : undefined,
  );
  return sql<boolean>`exists (select 1 from ${grant} where ${grant.kind} = ${kind}
    and ${grant.resourceId} = ${id} and ${grant.action} = 'use' and ${subject})`;
}

/** Reads an administration snapshot without materializing users from organization membership. */
export async function readGrants(db: PostgresJsDatabase, kind: string, ids: readonly string[]) {
  const scopes = new Map<string, GrantScope>();
  if (!ids.length) return scopes;
  const rows = await db.select().from(grant).where(and(
    eq(grant.kind, kind), eq(grant.action, "use"), inArray(grant.resourceId, [...new Set(ids)]),
  )).orderBy(grant.subjectId);
  for (const row of rows) {
    const scope = scopes.get(row.resourceId) ?? grantScope();
    if (row.subjectType === "all_organizations") scope.organizationIds = null;
    if (row.subjectType === "organization") scope.organizationIds?.push(row.subjectId!);
    if (row.subjectType === "user") scope.userIds.push(row.subjectId!);
    scopes.set(row.resourceId, scope);
  }
  return scopes;
}

/** Replace only the three supported use grants. The owner holds the resource revision lock. */
export async function replaceGrants(db: PostgresJsDatabase, kind: string, resourceId: string, scope: GrantScope) {
  const target = { kind, resourceId, action: "use" };
  const rows: (typeof grant.$inferInsert)[] = [];
  if (scope.organizationIds === null) rows.push({ ...target, subjectType: "all_organizations" });
  else for (const subjectId of new Set(scope.organizationIds)) rows.push({ ...target, subjectType: "organization", subjectId });
  for (const subjectId of new Set(scope.userIds)) rows.push({ ...target, subjectType: "user", subjectId });
  await db.transaction(async tx => {
    await tx.delete(grant).where(and(eq(grant.kind, kind), eq(grant.resourceId, resourceId), eq(grant.action, "use"),
      inArray(grant.subjectType, ["all_organizations", "organization", "user"])));
    // Each row binds several parameters; large mixed grants can exceed PostgreSQL's bind limit.
    for (let offset = 0; offset < rows.length; offset += 5000)
      await tx.insert(grant).values(rows.slice(offset, offset + 5000));
  });
}
