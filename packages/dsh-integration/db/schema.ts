import { member, organization } from "@mothership/identity/db";
import { sql } from "drizzle-orm";
import { boolean, check, text, integer, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";

/** Workspace choices survive instance replacement and resource upgrades. */
export const resourcePreference = pgTable("dsh_resource_preferences", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  memberId: uuid("member_id").notNull().references(() => member.id, { onDelete: "cascade" }),
  workspaceSource: text("workspace_source", { enum: ["cloud", "local"] }).notNull(),
  workspaceId: uuid("workspace_id").notNull(),
  resourceId: uuid("resource_id").notNull(),
  enabled: boolean().notNull().default(true),
  revision: integer().notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("dsh_resource_preferences_source_check", sql`${table.workspaceSource} in ('cloud', 'local')`),
  unique("dsh_resource_preferences_scope_resource_unique").on(
    table.organizationId, table.memberId, table.workspaceSource, table.workspaceId, table.resourceId),
]);
