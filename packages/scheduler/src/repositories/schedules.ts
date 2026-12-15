import { and, count, desc, eq, getTableColumns, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { run, schedule } from "../../db/schema";
import type { Overrides, Run, Source, Status } from "../../contracts";

export type Settings = typeof schedule.$inferSelect;
export type HistoryQuery = {
  taskId?: string; ownerId?: string; source?: Source; status?: Status; page: number; pageSize: number;
};
// PostgreSQL 的文本时间带空格与短偏移；转换为所有浏览器都能解析的 ISO 时间。
const instant = (column: typeof run.startedAt | typeof run.scheduledAt | typeof run.finishedAt) =>
  sql<string>`${column}`.mapWith(value => new Date(value).toISOString());
const projection = { ...getTableColumns(run), scheduledAt: instant(run.scheduledAt), startedAt: instant(run.startedAt),
  finishedAt: instant(run.finishedAt), source: schedule.source, ownerId: schedule.ownerId, key: schedule.key };

/** 只在单实例启动时恢复中断；不推断上次进程是否已经执行了业务写入。 */
export function schedules(db: PostgresJsDatabase) {
  return {
    async recover() {
      await db.update(run).set({ status: "interrupted", finishedAt: new Date().toISOString(), reason: "服务中断，未自动重试" })
        .where(inArray(run.status, ["running", "cancelling"]));
    },
    async clean(now: number) {
      await db.delete(run).where(lt(run.finishedAt, new Date(now - 30 * 86400000).toISOString()));
    },
    // 被移除的任务也要撤销旧弹窗的修订；仍保留覆盖值供以后恢复。
    async retire(ownerId: string, retained: string[]) {
      await db.update(schedule).set({ revision: sql`${schedule.revision} + 1` }).where(and(
        eq(schedule.source, "extension"), eq(schedule.ownerId, ownerId), retained.length ? notInArray(schedule.key, retained) : undefined));
    },
    // 每次启动和热切换都换修订，防止旧弹窗在同键换版后执行新处理器。
    async register(source: Source, ownerId: string, keys: string[], reinstall: string | null) {
      const changed = sql`${schedule.reinstall} is distinct from excluded.reinstall`;
      const rows = await db.insert(schedule).values(keys.map(key => ({ source, ownerId, key, reinstall, enabled: reinstall ? false : null })))
        .onConflictDoUpdate({ target: [schedule.source, schedule.ownerId, schedule.key], set: {
          reinstall, revision: sql`${schedule.revision} + 1`,
          enabled: sql`case when ${changed} then false else ${schedule.enabled} end`,
          updatedAt: sql`case when ${changed} then now() else ${schedule.updatedAt} end`,
          updatedBy: sql`case when ${changed} then null else ${schedule.updatedBy} end`,
        } }).returning();
      return new Map(rows.map(row => [row.key, row]));
    },
    async update(id: string, revision: number, changes: Overrides, actor: string) {
      const [saved] = await db.update(schedule).set({ ...changes, updatedAt: new Date(), updatedBy: actor, revision: revision + 1 })
        .where(and(eq(schedule.id, id), eq(schedule.revision, revision))).returning();
      return saved;
    },
    async insert({ source, ownerId, key, ...record }: Run) {
      await db.insert(run).values(record);
    },
    async finish(id: string, status: Status, reason: string | null, finishedAt: string | null) {
      await db.update(run).set({ status, reason, finishedAt }).where(eq(run.id, id));
    },
    async latest(ids: string[]) {
      if (!ids.length) return [];
      return db.selectDistinctOn([run.taskId], projection).from(run).innerJoin(schedule, eq(run.taskId, schedule.id))
        .where(inArray(run.taskId, ids)).orderBy(run.taskId, desc(run.scheduledAt), desc(run.id));
    },
    async today() {
      const [stats] = await db.select({ success: sql<number>`count(*) filter (where status = 'success')::int`,
        failed: sql<number>`count(*) filter (where status in ('failed', 'timeout', 'interrupted'))::int` })
        .from(run).where(gte(run.finishedAt, sql`date_trunc('day', now(), 'Asia/Shanghai')`));
      return stats;
    },
    async history({ taskId, ownerId, source, status, page, pageSize }: HistoryQuery) {
      const where = and(taskId ? eq(run.taskId, taskId) : undefined, ownerId ? eq(schedule.ownerId, ownerId) : undefined,
        source && eq(schedule.source, source), status && eq(run.status, status));
      const join = eq(run.taskId, schedule.id);
      const [items, [stats]] = await Promise.all([
        db.select(projection).from(run).innerJoin(schedule, join).where(where).orderBy(desc(run.scheduledAt), desc(run.id))
          .limit(pageSize).offset((page - 1) * pageSize),
        db.select({ total: count() }).from(run).innerJoin(schedule, join).where(where),
      ]);
      return { items, page, pageSize, total: stats.total };
    },
  };
}
export type Repository = ReturnType<typeof schedules>;
