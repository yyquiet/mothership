import { boolean, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { Source, Status, Trigger } from "../contracts";

// null 表示跟随当前声明。包升级不复制旧版默认值，也不删除已移除任务的历史。
export const schedule = pgTable("scheduler_task", {
  id: uuid().defaultRandom().primaryKey(),
  source: text().$type<Source>().notNull(),
  ownerId: text("owner_id").notNull(),
  key: text().notNull(),
  reinstall: uuid(),
  enabled: boolean(),
  cron: text(),
  timeoutSeconds: integer("timeout_seconds"),
  revision: integer().default(1).notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, t => [unique().on(t.source, t.ownerId, t.key)]);

// 历史使用触发时的名称和版本，禁止写入处理器返回值、异常文本或业务内容。
export const run = pgTable("scheduler_run", {
  id: uuid().primaryKey(),
  taskId: uuid("task_id").notNull().references(() => schedule.id),
  owner: text().notNull(),
  title: text().notNull(),
  version: text().notNull(),
  trigger: text().$type<Trigger>().notNull(),
  actorId: text("actor_id"),
  status: text().$type<Status>().notNull(),
  reason: text(),
  reasonCode: text("reason_code"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true, mode: "string" }).notNull(),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
}, t => [index().on(t.taskId, t.scheduledAt), index().on(t.scheduledAt), index().on(t.finishedAt)]);
