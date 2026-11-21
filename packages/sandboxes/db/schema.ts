import { boolean, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { member, organization } from "@mothership/identity/db";

export const sandbox = pgTable("workspaces", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id),
  memberId: uuid("member_id").notNull().references(() => member.id),
  image: text().notNull(),
  instanceId: uuid("instance_id").unique(),
  providerId: text("provider_id"),
  state: text({ enum: ["assigned", "starting", "ready", "stopping", "stopped", "failed", "expired"] })
    .notNull().default("assigned"),
  persistent: boolean().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique().on(table.organizationId, table.memberId)]);
