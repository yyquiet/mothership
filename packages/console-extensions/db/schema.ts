import { boolean, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { Manifest } from "@mothership/console-sdk";

/** Installation identity survives package upgrades and deactivation. */
export const installation = pgTable("console_extension", {
  id: uuid().defaultRandom().primaryKey(),
  key: text().notNull().unique(),
  revision: integer().default(0).notNull(),
  uninstalled: boolean().default(false).notNull(),
  // Cleanup can include a rejected re-upload, which must never become selectable history.
  cleanupDigests: jsonb("cleanup_digests").$type<string[]>().default([]).notNull(),
  desired: text(),
  running: text(),
  generation: uuid(),
  failure: text(),
  failureCode: text("failure_code"),
  configRevision: integer("config_revision").default(0).notNull(),
  sealed: text(),
});

/** Only confirmed immutable artifacts enter the rollback history. */
export const artifact = pgTable(
  "console_extension_artifact",
  {
    id: uuid().defaultRandom().primaryKey(),
    key: text()
      .notNull()
      .references(() => installation.key),
    version: text().notNull(),
    digest: text().notNull().unique(),
    available: boolean().default(true).notNull(),
    manifest: jsonb().$type<Manifest>().notNull(),
  },
  (table) => [unique().on(table.key, table.version)],
);

/** Audit intent and activation without capturing configuration values. */
export const extensionEvent = pgTable("console_extension_event", {
  id: uuid().defaultRandom().primaryKey(),
  // A process restart is auditable even if no enterprise package has been installed.
  requestId: text("request_id").unique(),
  installationId: uuid("installation_id").references(() => installation.id),
  actorId: text("actor_id"),
  action: text().notNull(),
  digest: text(),
  at: timestamp({ withTimezone: true }).defaultNow().notNull(),
});
