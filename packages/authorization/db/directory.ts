import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

/** A group and department may have identical external IDs in a single source. */
export type DirectorySubject = { kind: "group" | "department"; externalId: string; name: string };

/** Only the host activates sources. The last successful snapshot survives deactivation. */
export const directorySource = pgTable("directory_sources", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  digest: text().notNull(),
  generation: text().notNull(),
  configRevision: text("config_revision").notNull(),
  active: boolean().notNull(),
  knowledgePolicy: boolean("knowledge_policy").notNull(),
  frozen: boolean().notNull().default(false),
  revision: integer().notNull().default(0),
  snapshotHash: text("snapshot_hash"),
  snapshotDigest: text("snapshot_digest"),
  snapshotConfig: text("snapshot_config"),
  subjects: jsonb().$type<DirectorySubject[]>().notNull().default([]),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
});

/** Only active platform membership generations are projected at sync time. */
export const directoryRelation = pgTable("directory_relations", {
  id: uuid().primaryKey().defaultRandom(),
  sourceId: uuid("source_id").notNull().references(() => directorySource.id),
  kind: text().$type<DirectorySubject["kind"]>().notNull(),
  externalId: text("external_id").notNull(),
  organizationId: uuid("organization_id").notNull(),
  userId: text("user_id").notNull(),
  memberId: uuid("member_id").notNull(),
  generation: uuid().notNull(),
}, t => [
  unique("directory_relation_target").on(t.sourceId, t.kind, t.externalId, t.memberId),
  index("directory_relation_user").on(t.userId),
]);

/** A null policy is a deliberate unbind. Unavailable sources must never cascade away a binding. */
export type DirectoryPolicy = Pick<DirectorySubject, "kind" | "externalId"> & { sourceId: string; digest: string; configRevision: string };
export const resourcePolicy = pgTable("resource_policies", {
  id: uuid().primaryKey().defaultRandom(),
  resourceId: uuid("resource_id").notNull(),
  kind: text().notNull().default("knowledge"),
  action: text().notNull().default("use"),
  revision: integer().notNull(),
  policy: jsonb().$type<DirectoryPolicy>(),
}, t => [unique().on(t.kind, t.resourceId, t.action),
  check("resource_policy_knowledge_use", sql`${t.kind} = 'knowledge' and ${t.action} = 'use'`)]);

/** Retains the preview and the approved change independently of future policy revisions. */
export const policyEvent = pgTable("directory_policy_events", {
  id: uuid().primaryKey().defaultRandom(),
  actorId: text("actor_id").notNull(),
  resourceId: uuid("resource_id").notNull(),
  operation: text().$type<"preview" | "apply">().notNull(),
  revision: integer().notNull(),
  previous: jsonb().$type<DirectoryPolicy>(),
  candidate: jsonb().$type<DirectoryPolicy>(),
  fingerprint: text().notNull(),
  previewId: uuid("preview_id"),
  at: timestamp({ withTimezone: true }).defaultNow().notNull(),
});
