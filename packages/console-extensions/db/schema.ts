import { integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { Manifest } from "@mothership/console-sdk";

/** Installation identity survives package upgrades and deactivation. */
export const installation = pgTable("console_extension", {
  id: uuid().defaultRandom().primaryKey(),
  key: text().notNull().unique(),
  revision: integer().default(0).notNull(),
  desired: text(),
  running: text(),
  generation: uuid(),
  failure: text(),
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
    manifest: jsonb().$type<Manifest>().notNull(),
  },
  (table) => [unique().on(table.key, table.version)],
);

/** Audit intent and activation without capturing configuration values. */
export const extensionEvent = pgTable("console_extension_event", {
  id: uuid().defaultRandom().primaryKey(),
  installationId: uuid("installation_id")
    .notNull()
    .references(() => installation.id),
  actorId: text("actor_id"),
  action: text().notNull(),
  digest: text(),
  at: timestamp({ withTimezone: true }).defaultNow().notNull(),
});
