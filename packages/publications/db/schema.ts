import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organization, user } from "@mothership/identity/db";

export const resource = pgTable("enterprise_resources", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id),
  kind: text({ enum: ["model", "skill", "mcp", "agent"] }).notNull(),
  key: text().notNull(),
  name: text().notNull(),
  audience: jsonb().$type<string[]>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique().on(table.organizationId, table.kind, table.key)]);

export const version = pgTable("resource_versions", {
  id: uuid().primaryKey().defaultRandom(),
  resourceId: uuid("resource_id").notNull().references(() => resource.id),
  number: integer().notNull(),
  definition: jsonb().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
}, (table) => [unique().on(table.resourceId, table.number)]);

export const publicationEvent = pgTable("publication_events", {
  id: uuid().primaryKey().defaultRandom(),
  resourceId: uuid("resource_id").notNull().references(() => resource.id),
  versionId: uuid("version_id").references(() => version.id),
  userId: text("user_id").notNull().references(() => user.id),
  operation: text({ enum: ["publish", "withdraw", "restore", "audience"] }).notNull(),
  at: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [index().on(table.resourceId, table.at)]);
