import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { member, user } from "@mothership/identity/db";
import type { DataScope, RoleScope } from "../src/permissions";

export { resourceGrant } from "./grants";

/** Role keys remain stable when the display name changes. */
export const role = pgTable("roles", {
  id: uuid().primaryKey().defaultRandom(),
  key: text().notNull().unique(),
  name: text().notNull(),
  scope: text().$type<RoleScope>().notNull(),
}, (t) => [check("roles_scope_check", sql`${t.scope} in ('platform', 'organization')`)]);

/** Contains concrete actions only. Wildcards are expanded before synchronization. */
export const permission = pgTable("permissions", {
  id: uuid().primaryKey().defaultRandom(),
  key: text().notNull().unique(),
  scopes: text().array().$type<DataScope[]>().notNull(),
  requiresGrant: boolean("requires_grant").notNull(),
});

/** The widest effective scope is computed across bindings, never within one role. */
export const rolePermission = pgTable("role_permissions", {
  id: uuid().primaryKey().defaultRandom(),
  roleId: uuid("role_id").notNull().references(() => role.id, { onDelete: "cascade" }),
  permissionId: uuid("permission_id").notNull().references(() => permission.id, { onDelete: "cascade" }),
  scope: text().$type<DataScope>().notNull(),
}, (t) => [unique().on(t.roleId, t.permissionId), check("role_permissions_scope_check", sql`${t.scope} in ('all', 'organization', 'self')`)]);

/** Platform bindings persist across membership changes. */
export const userRole = pgTable("user_roles", {
  id: uuid().primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => user.id),
  roleId: uuid("role_id").notNull().references(() => role.id),
}, (t) => [unique().on(t.userId, t.roleId)]);

/** A member belongs to exactly one organization. */
export const memberRole = pgTable("member_roles", {
  id: uuid().primaryKey().defaultRandom(),
  memberId: uuid("member_id").notNull().references(() => member.id),
  roleId: uuid("role_id").notNull().references(() => role.id),
}, (t) => [unique().on(t.memberId, t.roleId)]);
export * from "./directory";
