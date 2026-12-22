import { and, count, desc, eq, getTableColumns, gte, inArray, lt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { outcome, publicRun, type RunResult } from "../services/errors";
import { run, schedule } from "../../db/schema";
import type { Overrides, Run, Source, Status } from "../../contracts";

export type Settings = typeof schedule.$inferSelect;
/** 重装事件标识和当次确认包中的任务键，不包含后续升级新增的任务。 */
export type Reinstall = { id: string; taskKeys: readonly string[] };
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
      await db.update(run).set({ ...outcome("SCHEDULER_INTERRUPTED"), finishedAt: new Date().toISOString() })
        .where(inArray(run.status, ["running", "cancelling"]));
    },
    async clean(now: number) {
      await db.delete(run).where(lt(run.finishedAt, new Date(now - 30 * 86400000).toISOString()));
    },
    // 一个来源一次登记。每次启动都换修订，防止旧弹窗在同键换版后执行新处理器。
    async register(source: Source, ownerId: string, keys: string[], event: Reinstall | null) {
      const reinstall = event?.id ?? null;
      const changed = sql`${schedule.reinstall} is distinct from excluded.reinstall`;
      // 新键只有在重装包中才暂停。已有任务只在跨重装时重置，普通重启保留管理员的选择。
      const rows = await db.insert(schedule).values(keys.map(key => ({
        source, ownerId, key, reinstall, enabled: event?.taskKeys.includes(key) ? false : null,
      })))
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
      await db.insert(run).values({ ...record, reasonCode: record.reasonCode ?? null });
    },
    async finish(id: string, result: RunResult, finishedAt: string | null) {
      // 同一运行的结果允许重投；已终结的记录不再被迟到的状态覆盖。
      await db.update(run).set({ ...result, finishedAt })
        .where(and(eq(run.id, id), inArray(run.status, ["running", "cancelling"])));
    },
    async latest(ids: string[]) {
      if (!ids.length) return [];
      const rows = await db.selectDistinctOn([run.taskId], projection).from(run).innerJoin(schedule, eq(run.taskId, schedule.id))
        .where(inArray(run.taskId, ids)).orderBy(run.taskId, desc(run.scheduledAt), desc(run.id));
      return rows.map(publicRun);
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
      return { items: items.map(publicRun), page, pageSize, total: stats.total };
    },
  };
}
export type Repository = ReturnType<typeof schedules>;
