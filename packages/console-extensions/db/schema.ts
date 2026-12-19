import { boolean, foreignKey, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { Contracts, Manifest } from "@mothership/console-sdk";
import type { BindingPolicy, LoadFailureRecord, RuntimeCleanup } from "../contracts";

/** Installation identity survives package upgrades and deactivation. */
export const installation = pgTable("console_extension", {
  id: uuid().defaultRandom().primaryKey(),
  key: text().notNull().unique(),
  revision: integer().default(0).notNull(),
  uninstalled: boolean().default(false).notNull(),
  // Cleanup can include a rejected re-upload, which must never become selectable history.
  cleanupDigests: jsonb("cleanup_digests").$type<string[]>().default([]).notNull(),
  // 与停用意图一起提交，清理回执只对同一安装修订有效。
  runtimeCleanup: jsonb("runtime_cleanup").$type<RuntimeCleanup>(),
  desired: text(),
  // 仅记录成功发布的摘要；清理期间无运行代次，不能用它授予执行权。
  lastGood: text("last_good"),
  running: text(),
  generation: uuid(),
  failure: jsonb().$type<LoadFailureRecord>(),
  configRevision: integer("config_revision").default(0).notNull(),
  sealed: text(),
});

/** 逻辑路径只指向已确认写入的对象；空指针遮蔽已删除的旧版同名文件。 */
export const extensionFile = pgTable("console_extension_file", {
  id: uuid().defaultRandom().primaryKey(),
  installationId: uuid("installation_id").notNull().references(() => installation.id),
  path: text().notNull(),
  objectId: uuid("object_id"),
}, table => [unique().on(table.installationId, table.path)]);

/** 组织及个人的密文与修订按归属独立保存，不随每次读取安装记录加载。 */
export const scopedConfig = pgTable("console_extension_config", {
  id: uuid().defaultRandom().primaryKey(),
  installationId: uuid("installation_id").notNull(),
  scope: text().notNull(),
  ownerId: text("owner_id").notNull(),
  revision: integer().notNull(),
  sealed: text().notNull(),
}, table => [
  unique().on(table.installationId, table.scope, table.ownerId),
  foreignKey({ name: "extension_config_installation_fk", columns: [table.installationId], foreignColumns: [installation.id] }),
]);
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
    serviceSignatures: jsonb("service_signatures").$type<Contracts["services"]>().notNull().default({}),
  },
  (table) => [unique().on(table.key, table.version)],
);

/** 同一控制层只有一套服务路由，使用选择事务的同一把锁串行变更。 */
export const servicePolicy = pgTable("console_extension_service_policy", {
  id: uuid().defaultRandom().primaryKey(),
  revision: integer().notNull(),
  policy: jsonb().$type<BindingPolicy>().notNull(),
});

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
