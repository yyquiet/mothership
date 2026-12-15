import { Cron } from "croner";
import type { Overview, Overrides, Plan, Run } from "../../contracts";
import type { Repository, Settings } from "../repositories/schedules";
import { executor, SchedulerError, type Provider } from "./executor";

function calendar(pattern: string) {
  if (pattern.length <= 128 && /^[\d*/, \-]+$/.test(pattern)) {
    try {
      const cron = new Cron(pattern, { mode: "5-part", timezone: "Asia/Shanghai", domAndDow: false });
      if (cron.nextRun()) return cron;
    } catch { /* 统一返回可操作的校验提示，不透传解析器异常。 */ }
  }
  throw new SchedulerError(422, "请输入有效的五段数字 Cron，如 0 2 * * *");
}
function plan(defaults: Plan, settings: Overrides, now: number) {
  const cron = settings.cron ?? defaults.cron;
  const enabled = settings.enabled ?? defaults.enabled;
  const timeoutSeconds = settings.timeoutSeconds ?? defaults.timeoutSeconds;
  const clock = calendar(cron);
  const next = enabled ? clock.nextRun(new Date(now)) : null;
  return { clock, enabled, cron, timeoutSeconds, next };
}
type Entry = ReturnType<typeof plan> & {
  provider: Provider; task: Provider["tasks"][number]; defaults: Plan; settings: Settings; available: boolean;
};
const stale = () => new SchedulerError(409, "任务已变更，请刷新后重试");

/** 启动后只计算未来的分钟。错过完整时间窗口时跳过，不创建补跑队列。 */
export function registry(repo: Repository) {
  const entries = new Map<string, Entry>();
  const workers = executor(repo);
  const unavailable: string[] = [];
  let first = 0;
  function find(id: string, revision: number) {
    const entry = entries.get(id);
    if (!entry?.available || revision !== entry.settings.revision) throw stale();
    return entry;
  }
  function removeOwner(ownerId: string) {
    for (const [id, entry] of [...entries]) {
      if (entry.provider.source !== "extension" || entry.provider.ownerId !== ownerId) continue;
      entries.delete(id);
      workers.stop(id);
    }
  }
  async function register(provider: Provider) {
    if (!provider.tasks.length) return;
    const rows = await repo.register(provider.source, provider.ownerId, provider.tasks.map(task => task.key), provider.reinstall ?? null);
    const candidates = provider.tasks.map(task => {
      const defaults = { enabled: task.enabled ?? true, cron: task.cron, timeoutSeconds: task.timeoutSeconds ?? 600 };
      if (!Number.isInteger(defaults.timeoutSeconds) || defaults.timeoutSeconds < 1 || defaults.timeoutSeconds > 3600)
        throw new SchedulerError(422, "超时时间应为 1 至 3600 秒");
      const settings = rows.get(task.key)!;
      return { provider, task, defaults, settings, available: true, ...plan(defaults, settings, Date.now()) };
    });
    // 所有计划可用后才发布，后面的任务失败不能留下已可执行的前半组。
    for (const entry of candidates) entries.set(entry.settings.id, entry);
  }
  function launch(entry: Entry, scheduledAt: Date, actorId: string | null) {
    const { task, settings, provider } = entry;
    const run: Run = {
      id: crypto.randomUUID(), taskId: settings.id, source: provider.source, ownerId: provider.ownerId, owner: provider.owner,
      version: provider.version, key: task.key, title: task.title, trigger: actorId ? "manual" : "scheduled", actorId,
      scheduledAt: scheduledAt.toISOString(), startedAt: new Date().toISOString(), finishedAt: null, status: "running", reason: null,
    };
    return workers.launch(run, entry.timeoutSeconds, task.execute);
  }
  return {
    async start(providers: Provider[]) {
      await repo.recover();
      await repo.clean(Date.now());
      const owners = new Set<string>();
      for (const provider of providers) {
        const identity = provider.source + ":" + provider.ownerId;
        if (owners.has(identity)) throw new SchedulerError(409, "重复注册任务来源");
        owners.add(identity);
        try { await register(provider); }
        catch (error) {
          if (provider.source !== "extension") throw error;
          unavailable.push(provider.owner);
          console.warn("扩展任务注册失败，请检查任务声明和数据库后重启，安装 ID：%s", provider.ownerId);
        }
      }
    },
    async tick(now = Date.now()) {
      const due: { entry: Entry; scheduled: Date }[] = [];
      for (const entry of entries.values()) {
        if (!entry.available || !entry.next || entry.next.getTime() > now) continue;
        const scheduled = entry.next;
        entry.next = entry.clock.nextRun(new Date(now));
        if (now - scheduled.getTime() < 60000) due.push({ entry, scheduled });
      }
      if (!due.length) return;
      // 同一分钟争用执行槽时轮换首个任务，避免固定顺序下尾部任务永远被跳过。
      const start = first % due.length;
      if (due.length > 1) first = start + 1;
      await Promise.all(due.map((_, index) => {
        const { entry, scheduled } = due[(start + index) % due.length];
        return launch(entry, scheduled, null);
      }));
    },
    async overview(): Promise<Overview> {
      const [rows, stats] = await Promise.all([repo.latest([...entries.keys()]), repo.today()]);
      const latest = new Map(rows.map(row => [row.taskId, row]));
      const tasks = [];
      for (const [id, entry] of entries) {
        const { settings, task, provider, defaults, next, enabled, cron, timeoutSeconds } = entry;
        const active = workers.active(id);
        if (!entry.available && !active) continue;
        tasks.push({ id, source: provider.source, ownerId: provider.ownerId, owner: provider.owner, version: provider.version,
          key: task.key, title: task.title, revision: settings.revision, defaults, enabled, cron, timeoutSeconds,
          overrides: { enabled: settings.enabled, cron: settings.cron, timeoutSeconds: settings.timeoutSeconds },
          next: entry.available && next ? next.toISOString() : null, active, last: latest.get(id) ?? null });
      }
      return { tasks, unavailable, ...stats };
    },
    async save(id: string, revision: number, changes: Overrides, actor: string) {
      const entry = find(id, revision);
      const updated = plan(entry.defaults, changes, Date.now());
      const settings = await repo.update(id, revision, changes, actor);
      if (!settings) throw stale();
      Object.assign(entry, updated, { settings });
      return { revision: settings.revision };
    },
    manual(id: string, revision: number, actor: string) {
      return launch(find(id, revision), new Date(), actor);
    },
    // 热启用、升级或停用不改任务覆盖键；旧处理器先取消，再注册新版本的声明。
    async swap(provider: Provider | null, ownerId: string) {
      removeOwner(ownerId);
      if (provider) await register(provider);
    },
    // 停用立即撤权；在进程重启前撤销停用时，只恢复仍在运行的旧版本。
    availability(ownerId: string, available: boolean) {
      for (const [id, entry] of entries) {
        if (entry.provider.source !== "extension" || entry.provider.ownerId !== ownerId || entry.available === available) continue;
        entry.available = available;
        if (!available) workers.stop(id);
        else if (entry.enabled) entry.next = entry.clock.nextRun();
      }
    },
    history: repo.history,
    stop: workers.stop,
    close: workers.close,
  };
}
export type Registry = ReturnType<typeof registry>;
