import { and, eq, inArray, or, sql, type SQLWrapper } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { resourceGrant as grant } from "../db/grants";
import { directoryRelation as relation, directorySource as source, resourcePolicy as binding } from "../db/directory";
import { availableSnapshot } from "./repositories/directory";

/** null covers current and future active organizations. Direct users are independent. */
export interface GrantScope {
  organizationIds: string[] | null;
  userIds: string[];
  /** 仅模型授权使用；与工作台账号、成员和组织完全独立。 */
  extensionIds?: string[];
}

/** Empty grants default to no access. */
export function grantScope(): GrantScope {
  return { organizationIds: [], userIds: [] };
}

/** Correlated predicate for use before ordering, counting or paginating a resource query. */
export function grantedTo(kind: string | SQLWrapper, id: SQLWrapper, organizationId: string, userId?: string,
  member?: { id: string; generation: string }) {
  const subject = or(
    eq(grant.subjectType, "all_organizations"),
    and(eq(grant.subjectType, "organization"), eq(grant.subjectId, organizationId)),
    userId ? and(eq(grant.subjectType, "user"), eq(grant.subjectId, userId)) : undefined,
  );
  const acl = sql<boolean>`exists (select 1 from ${grant} where ${grant.kind} = ${kind}
    and ${grant.resourceId} = ${id} and ${grant.action} = 'use' and ${subject})`;
  if (typeof kind === "string" && kind !== "knowledge") return acl;
  // A binding without a live provider or matching member must deny. Start from the binding
  // so deleting or disabling its provider can never turn the condition into "unbound".
  const matches = member?.id && member.generation && userId ? sql`exists (
    select 1 from ${source} join ${relation} on ${relation.sourceId} = ${source.id}
    where ${source.id}::text = ${binding.policy}->>'sourceId' and ${availableSnapshot} and ${source.knowledgePolicy}
      and ${source.digest} = ${binding.policy}->>'digest' and ${source.configRevision} = ${binding.policy}->>'configRevision'
      and ${relation.kind} = ${binding.policy}->>'kind' and ${relation.externalId} = ${binding.policy}->>'externalId'
      and ${relation.organizationId} = ${organizationId} and ${relation.userId} = ${userId}
      and ${relation.memberId} = ${member.id} and ${relation.generation} = ${member.generation}
  )` : sql`false`;
  return sql<boolean>`(${acl} and not exists (
    select 1 from ${binding} where ${binding.kind} = ${kind} and ${binding.resourceId} = ${id}
    and ${binding.action} = 'use' and ${binding.policy} is not null and not ${matches}
  ))`;
}

/** 扩展不继承用户、组织或全员的模型授权。仅供模型目录做只读可用性判断。 */
export function grantedToExtension(id: SQLWrapper, installationId: string) {
  return sql<boolean>`exists (select 1 from ${grant} where ${grant.kind} = 'model' and ${grant.action} = 'use'
    and ${grant.resourceId} = ${id} and ${grant.subjectType} = 'extension' and ${grant.subjectId} = ${installationId})`;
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
    if (row.subjectType === "extension") (scope.extensionIds ??= []).push(row.subjectId!);
    scopes.set(row.resourceId, scope);
  }
  return scopes;
}

/** 仅模型接受扩展主体。调用者在资源修订锁内替换整份授权。 */
export async function replaceGrants(db: PostgresJsDatabase, kind: string, resourceId: string, scope: GrantScope) {
  const target = { kind, resourceId, action: "use" };
  const rows: (typeof grant.$inferInsert)[] = [];
  if (scope.organizationIds === null) rows.push({ ...target, subjectType: "all_organizations" });
  else for (const subjectId of new Set(scope.organizationIds)) rows.push({ ...target, subjectType: "organization", subjectId });
  for (const subjectId of new Set(scope.userIds)) rows.push({ ...target, subjectType: "user", subjectId });
  if (kind === "model") for (const subjectId of new Set(scope.extensionIds)) rows.push({ ...target, subjectType: "extension", subjectId });
  await db.transaction(async tx => {
    await tx.delete(grant).where(and(eq(grant.kind, kind), eq(grant.resourceId, resourceId), eq(grant.action, "use"),
      inArray(grant.subjectType, ["all_organizations", "organization", "user", "extension"])));
    // Each row binds several parameters; large mixed grants can exceed PostgreSQL's bind limit.
    for (let offset = 0; offset < rows.length; offset += 5000)
      await tx.insert(grant).values(rows.slice(offset, offset + 5000));
  });
}

/** 卸载事务持有安装锁；返回需要作废旧授权修订的模型。 */
export async function revokeExtensionModels(db: PostgresJsDatabase, id: string) {
  const rows = await db.delete(grant).where(and(eq(grant.kind, "model"), eq(grant.action, "use"),
    eq(grant.subjectType, "extension"), eq(grant.subjectId, id))).returning({ id: grant.resourceId });
  return rows.map(row => row.id);
}
