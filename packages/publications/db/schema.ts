import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organization, user } from "@mothership/identity/db";
import type { OrganizationIds, SystemDraft, SystemPublicationEventDetails, SystemPublicationOperation, SystemResourceKind } from "../contracts";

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

export const systemResource = pgTable("system_resources", {
  id: uuid().primaryKey().defaultRandom(),
  kind: text().$type<SystemResourceKind>().notNull(),
  key: text().notNull(),
  name: text().notNull(),
  organizationIds: jsonb("organization_ids").$type<OrganizationIds>().default(sql`'[]'::jsonb`),
  enabled: boolean().notNull().default(false),
  revision: integer().notNull().default(1),
  draft: jsonb().$type<SystemDraft<unknown>>(),
  currentVersionId: uuid("current_version_id").references((): AnyPgColumn => systemVersion.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [uniqueIndex("system_resources_kind_key_active_idx").on(table.kind, table.key).where(sql`${table.deletedAt} IS NULL`)]);

export const systemVersion = pgTable("system_resource_versions", {
  id: uuid().primaryKey().defaultRandom(),
  resourceId: uuid("resource_id").notNull().references(() => systemResource.id),
  number: integer().notNull(),
  name: text().notNull(),
  definition: jsonb().notNull(),
  notes: text(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
}, (table) => [unique().on(table.resourceId, table.number)]);

export const systemPublicationEvent = pgTable("system_publication_events", {
  id: uuid().primaryKey().defaultRandom(),
  resourceId: uuid("resource_id").notNull().references(() => systemResource.id),
  versionId: uuid("version_id").references(() => systemVersion.id),
  userId: text("user_id").notNull().references(() => user.id),
  operation: text().$type<SystemPublicationOperation>().notNull(),
  details: jsonb().$type<SystemPublicationEventDetails>(),
  at: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [index().on(table.resourceId, table.at)]);
