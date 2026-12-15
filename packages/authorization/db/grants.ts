import { sql } from "drizzle-orm";
import { check, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";

/** A grant follows the stable resource across all versions, independently of its current release. */
export const resourceGrant = pgTable("resource_grants", {
  id: uuid().primaryKey().defaultRandom(),
  kind: text().notNull(),
  resourceId: uuid("resource_id").notNull(),
  action: text().notNull(),
  subjectType: text("subject_type", { enum: ["all_organizations", "organization", "user", "member", "role", "extension"] }).notNull(),
  subjectId: text("subject_id"),
}, table => [
  unique("resource_grants_target").on(table.kind, table.resourceId, table.action, table.subjectType, table.subjectId).nullsNotDistinct(),
  index("resource_grants_subject").on(table.subjectType, table.subjectId, table.action, table.kind, table.resourceId),
  check("resource_grants_subject_valid", sql`
    (${table.subjectType} = 'all_organizations' and ${table.subjectId} is null)
    or (${table.subjectType} in ('organization', 'user', 'member', 'role') and ${table.subjectId} is not null and ${table.subjectId} <> '')
    or (${table.subjectType} = 'extension' and ${table.kind} = 'model' and ${table.action} = 'use'
      and ${table.subjectId} is not null and ${table.subjectId} <> '')`),
]);
