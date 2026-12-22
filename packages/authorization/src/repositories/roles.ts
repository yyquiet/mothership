import { AuthorizationError } from "../errors";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { memberRole, permission, role, rolePermission, userRole } from "../../db/schema";
import { mergePermissions, type RoleDefinition, type RoleScope } from "../permissions";

type Database = PostgresJsDatabase;

/** Deployment takes the exclusive counterpart before validating invitation and binding references. */
export function lockRoleConfiguration(db: Database) {
  return db.execute(sql`select pg_advisory_xact_lock_shared(161605, 3)`);
}

/** Reads all effective mappings in one statement so multiple actions cannot observe different deployments. */
export async function roleCatalog(db: Database, filter?: SQL): Promise<RoleDefinition[]> {
  const rows = await db.select({ key: role.key, name: role.name, scope: role.scope, action: permission.key, range: rolePermission.scope })
    .from(role).leftJoin(rolePermission, eq(role.id, rolePermission.roleId))
    .leftJoin(permission, eq(permission.id, rolePermission.permissionId)).where(filter).orderBy(role.key);
  const catalog = new Map<string, RoleDefinition>();
  for (const row of rows) {
    if (!catalog.has(row.key)) catalog.set(row.key, { key: row.key, name: row.name, scope: row.scope, permissions: {} });
    if (row.action && row.range) catalog.get(row.key)!.permissions[row.action] = row.range;
  }
  return [...catalog.values()];
}


/** Fetch only the subject's bindings and mappings on the same snapshot for every runtime check. */
export async function effectiveRoles(db: Database, userId: string, memberId?: string) {
  const platform = db.select({ id: userRole.roleId }).from(userRole).where(eq(userRole.userId, userId));
  const local = memberId ? db.select({ id: memberRole.roleId }).from(memberRole).where(eq(memberRole.memberId, memberId)) : null;
  const catalog = await roleCatalog(db, or(
    and(eq(role.scope, "platform"), inArray(role.id, platform)),
    local ? and(eq(role.scope, "organization"), inArray(role.id, local)) : undefined,
  ));
  const scope = memberId ? "organization" : "platform";
  const primary = resolveRoles(catalog, catalog.filter(entry => entry.scope === scope).map(entry => entry.key));
  return {
    role: primary.role, roleName: primary.roleName,
    platformAdmin: catalog.some(entry => entry.key === "platform_admin" && entry.scope === "platform"),
    permissions: mergePermissions(...catalog.map(entry => entry.permissions)),
  };
}

/** Resolves binding keys in bulk without exposing authorization tables to identity. */
export async function roleBindings(db: Database, scope: RoleScope, ids: readonly string[], lock = false) {
  const bindings = new Map<string, string[]>();
  if (!ids.length) return bindings;
  const table = scope === "platform" ? userRole : memberRole;
  const subject = scope === "platform" ? userRole.userId : memberRole.memberId;
  const query = db.select({ subject, key: role.key }).from(table).innerJoin(role, eq(role.id, table.roleId))
    .where(and(inArray(subject, [...new Set(ids)]), eq(role.scope, scope))).orderBy(role.key);
  const rows = await (lock ? query.for("share") : query);
  for (const row of rows) {
    if (!bindings.has(row.subject)) bindings.set(row.subject, []);
    bindings.get(row.subject)!.push(row.key);
  }
  return bindings;
}

/** Display the administrator binding first when multiple bindings exist. Authorization always uses the union. */
export function resolveRoles(catalog: readonly RoleDefinition[], keys: readonly string[] = []) {
  const roles = catalog.filter(role => keys.includes(role.key));
  const primary = roles.find(role => role.key === "platform_admin" || role.key === "admin") ?? roles[0];
  return {
    role: primary?.key ?? null,
    roleName: primary?.name ?? null,
    permissions: mergePermissions(...roles.map(role => role.permissions)),
  };
}

async function roleId(db: Database, scope: RoleScope, key: string) {
  const [found] = await db.select({ id: role.id }).from(role).where(and(eq(role.key, key), eq(role.scope, scope))).for("share");
  if (!found) throw new AuthorizationError("AUTHORIZATION_ROLE_UNKNOWN", "Unknown " + scope + " role: " + key);
  return found.id;
}

/** Replace all platform bindings in the caller's transaction after locking the account. */
export async function setUserRole(db: Database, userId: string, key: string | null) {
  const id = key === null ? null : await roleId(db, "platform", key);
  await db.delete(userRole).where(eq(userRole.userId, userId));
  if (id) await db.insert(userRole).values({ userId, roleId: id });
}

/** Replace organization bindings while holding the organization lock. Removal clears them. */
export async function setMemberRole(db: Database, memberId: string, key: string | null) {
  const id = key === null ? null : await roleId(db, "organization", key);
  await db.delete(memberRole).where(eq(memberRole.memberId, memberId));
  if (id) await db.insert(memberRole).values({ memberId, roleId: id });
}
