import { member, organization } from "@mothership/identity/db";
import { boolean, integer, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";

/** Member loading choices belong to stable resources, independently of their published versions. */
export const resourcePreference = pgTable("dsh_resource_preferences", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  memberId: uuid("member_id").notNull().references(() => member.id, { onDelete: "cascade" }),
  resourceId: uuid("resource_id").notNull(),
  enabled: boolean().notNull().default(true),
  revision: integer().notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [unique("dsh_resource_preferences_scope_resource_unique").on(table.organizationId, table.memberId, table.resourceId)]);
