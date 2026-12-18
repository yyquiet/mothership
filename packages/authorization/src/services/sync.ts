import { AuthorizationError } from "../errors";
import { eq, notInArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pendingInvitationRoleKeys } from "@mothership/identity/role-references";
import { memberRole, permission, role, rolePermission, userRole } from "../../db/schema";
import { parseRoles, permissionCatalog } from "../permissions";

async function loadRoles() {
  const source = await Bun.file(new URL("../../config/roles.yaml", import.meta.url)).text();
  try { return Bun.YAML.parse(source); }
  catch { throw new AuthorizationError("AUTHORIZATION_CONFIG_INVALID", "Invalid role configuration YAML"); }
}

/** Validate the deployment and atomically replace its mapping, preserving stable role IDs and grants. */
export async function syncAuthorization(db: PostgresJsDatabase, configuration?: unknown) {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(161605, 3)`);
    const roles = parseRoles(configuration === undefined ? await loadRoles() : configuration);
    const pending = new Set(await pendingInvitationRoleKeys(tx));
    const assigned = new Set([
      ...await tx.selectDistinct({ id: userRole.roleId }).from(userRole),
      ...await tx.selectDistinct({ id: memberRole.roleId }).from(memberRole),
    ].map(row => row.id));
    for (const current of await tx.select().from(role)) {
      const replacement = roles.find(entry => entry.key === current.key);
      if (replacement?.scope === current.scope) continue;
      if (pending.has(current.key) || assigned.has(current.id)) throw new AuthorizationError("AUTHORIZATION_ROLE_IN_USE", "Role in use: " + current.key);
      if (!replacement) await tx.delete(role).where(eq(role.id, current.id));
    }
    for (const [key, scope] of [["platform_admin", "platform"], ["member", "organization"], ["admin", "organization"]]) {
      if (!roles.some(entry => entry.key === key && entry.scope === scope)) throw new AuthorizationError("AUTHORIZATION_ROLE_REQUIRED", "Missing required role: " + key);
    }
    const saved = await tx.insert(role).values(roles.map(({ key, name, scope }) => ({ key, name, scope })))
      .onConflictDoUpdate({ target: role.key, set: { name: sql`excluded.name`, scope: sql`excluded.scope` } }).returning();
    await tx.delete(permission).where(notInArray(permission.key, permissionCatalog.map(entry => entry.key)));
    const actions = await tx.insert(permission).values(permissionCatalog)
      .onConflictDoUpdate({ target: permission.key, set: { scopes: sql`excluded.scopes`, requiresGrant: sql`excluded.requires_grant` } }).returning();
    const roleIds = new Map(saved.map(row => [row.key, row.id]));
    const actionIds = new Map(actions.map(row => [row.key, row.id]));
    const mappings = roles.flatMap(entry => Object.entries(entry.permissions).map(([action, scope]) =>
      ({ roleId: roleIds.get(entry.key)!, permissionId: actionIds.get(action)!, scope })));
    await tx.delete(rolePermission);
    if (mappings.length) await tx.insert(rolePermission).values(mappings);
  });
}
