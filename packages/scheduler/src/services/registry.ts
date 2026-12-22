import { Cron } from "croner";
import type { Overview, Overrides, Plan, Run } from "../../contracts";
import type { Repository, Settings } from "../repositories/schedules";
import { invalidTimeout, SchedulerError } from "./errors";
import { executor, type Provider } from "./executor";

function calendar(pattern: string) {
  if (pattern.length <= 128 && /^[\d*/, \-]+$/.test(pattern)) {
    try {
      const cron = new Cron(pattern, { mode: "5-part", timezone: "Asia/Shanghai", domAndDow: false });
      if (cron.nextRun()) return cron;
    } catch { /* 统一返回可操作的校验提示，不透传解析器异常。 */ }
  }
  throw new SchedulerError(422, "请输入有效的五段数字 Cron，如 0 2 * * *", "SCHEDULER_INVALID_CRON");
}
function plan(defaults: Plan, settings: Overrides) {
  const cron = settings.cron ?? defaults.cron;
  const enabled = settings.enabled ?? defaults.enabled;
  const timeoutSeconds = settings.timeoutSeconds ?? defaults.timeoutSeconds;
  const clock = calendar(cron);
  return { clock, enabled, cron, timeoutSeconds };
}
type Entry = ReturnType<typeof plan> & {
  provider: Provider; task: Provider["tasks"][number]; defaults: Plan; settings: Settings;
  next: Date | null; consumed: number; lastGranted: number;
};
const stale = () => new SchedulerError(409, "任务已变更，请刷新后重试", "SCHEDULER_TASK_CHANGED");

/** 启动后只计算未来的分钟。错过完整时间窗口时跳过，不创建补跑队列。 */
export function registry(repo: Repository) {
  const entries = new Map<string, Entry>();
  const workers = executor(repo);
  const registrationFailures: NonNullable<Overview["registrationFailures"]> = [];
  let grantOrder = 0;
  function find(id: string, revision: number) {
    const entry = entries.get(id);
    if (!entry || revision !== entry.settings.revision) throw stale();
    return entry;
  }
  async function register(provider: Provider) {
    if (!provider.tasks.length) return;
    const rows = await repo.register(provider.source, provider.ownerId, provider.tasks.map(task => task.key), provider.reinstall ?? null);
    const candidates = provider.tasks.map(task => {
      const defaults = { enabled: task.enabled ?? true, cron: task.cron, timeoutSeconds: task.timeoutSeconds ?? 600 };
      if (!Number.isInteger(defaults.timeoutSeconds) || defaults.timeoutSeconds < 1 || defaults.timeoutSeconds > 3600)
        throw invalidTimeout();
      const settings = rows.get(task.key)!;
      const initial = plan(defaults, settings);
      return { provider, task, defaults, settings, ...initial, next: initial.enabled ? initial.clock.nextRun() : null,
        consumed: 0, lastGranted: 0 };
    });
    // 所有计划可用后才发布，后面的任务失败不能留下已可执行的前半组。
    provider.onRegistered?.(async () => {
      // 先同步摘掉整组入口，再等已占用的槽结束；迟到的释放不能取消新注册的任务。
      await Promise.all(candidates.map(entry => {
        const id = entry.settings.id;
        if (entries.get(id) !== entry) return;
        entries.delete(id);
        return workers.retire(id);
      }));
    });
    for (const entry of candidates) entries.set(entry.settings.id, entry);
  }
  async function launch(entry: Entry, scheduledAt: Date, manual?: { actorId: string; signal: AbortSignal }) {
    const { task, settings, provider } = entry;
    const actorId = manual?.actorId ?? null;
    // 预检拒绝也需要审计编号，但尚未占槽，不能计入运行耗时。
    const id = crypto.randomUUID();
    const admit = task.admit;
    const check = admit && (async (signal: AbortSignal) => {
      signal.throwIfAborted();
      // 只中断准入等待。底层查询可能稍后才返回，已开始的处理器仍由执行器等待退出。
      const aborted = Promise.withResolvers<never>();
      const stop = () => aborted.reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      try {
        const allowed = await Promise.race([admit(id, actorId ?? undefined, signal), aborted.promise]);
        signal.throwIfAborted();
        if (!allowed) throw new SchedulerError(409, "Task dependencies unavailable.", "SCHEDULER_DEPENDENCY_BLOCKED");
      } finally { signal.removeEventListener("abort", stop); }
    });
    if (manual && check) {
      await check(manual.signal);
      manual.signal.throwIfAborted();
      if (find(settings.id, settings.revision) !== entry) throw stale();
    }
    const run: Run = {
      id, taskId: settings.id, source: provider.source, ownerId: provider.ownerId, owner: provider.owner,
      version: provider.version, key: task.key, title: task.title, trigger: actorId ? "manual" : "scheduled", actorId,
      scheduledAt: scheduledAt.toISOString(), startedAt: new Date().toISOString(), finishedAt: null, status: "running", reasonCode: null,
    };
    if (!check) return workers.launch(run, entry.timeoutSeconds, task.execute);
    return workers.launch(run, entry.timeoutSeconds, async context => {
      await check(context.signal);
      context.signal.throwIfAborted();
      return task.execute(context);
    });
  }
  return {
    async start(providers: Provider[]) {
      await repo.recover();
      await repo.clean(Date.now());
      const owners = new Set<string>();
      for (const provider of providers) {
        const identity = provider.source + ":" + provider.ownerId;
        if (owners.has(identity)) throw new SchedulerError(409, "重复注册任务来源", "SCHEDULER_DUPLICATE_SOURCE");
        owners.add(identity);
        try { await register(provider); }
        catch (error) {
          if (provider.source !== "extension") throw error;
          const failure = error instanceof SchedulerError ? error :
            new SchedulerError(503, "扩展任务注册失败，请检查任务声明和数据库后重启", "SCHEDULER_REGISTRATION_FAILED");
          registrationFailures.push({ owner: provider.owner, code: failure.code, message: failure.message });
          console.warn("扩展任务注册失败，请检查任务声明和数据库后重启，安装 ID：%s", provider.ownerId);
        }
      }
    },
    async tick(now = Date.now()) {
      workers.reconcile(now);
      const due: { entry: Entry; scheduled: Date }[] = [];
      for (const entry of entries.values()) {
        if (!entry.next || entry.next.getTime() > now) continue;
        // 不补跑完整过期的分钟，但仍检查最近一分钟是否有匹配的时刻。
        const cutoff = now - 60_000;
        const scheduled = entry.next.getTime() <= cutoff ? entry.clock.nextRun(new Date(cutoff)) : entry.next;
        if (!scheduled || scheduled.getTime() > now) {
          entry.next = scheduled;
          continue;
        }
        entry.consumed = scheduled.getTime();
        entry.next = entry.clock.nextRun(scheduled);
        due.push({ entry, scheduled });
      }
      // 优先派发最久没拿到执行位置的任务；按派发顺序记账，不受数据库返回顺序影响。
      due.sort((a, b) => a.entry.lastGranted - b.entry.lastGranted);
      await Promise.all(due.map(async ({ entry, scheduled }) => {
        const order = ++grantOrder;
        if (await launch(entry, scheduled)) entry.lastGranted = order;
      }));
    },
    async overview(): Promise<Overview> {
      const [rows, stats] = await Promise.all([repo.latest([...entries.keys()]), repo.today()]);
      const latest = new Map(rows.map(row => [row.taskId, row]));
      const tasks = [];
      for (const [id, entry] of entries) {
        const { settings, task, provider, defaults, next, enabled, cron, timeoutSeconds } = entry;
        const active = workers.active(id);
        tasks.push({ id, source: provider.source, ownerId: provider.ownerId, owner: provider.owner, version: provider.version,
          key: task.key, title: task.title, revision: settings.revision, defaults, enabled, cron, timeoutSeconds,
          overrides: { enabled: settings.enabled, cron: settings.cron, timeoutSeconds: settings.timeoutSeconds },
          next: next ? next.toISOString() : null, active, last: latest.get(id) ?? null });
      }
      return { tasks, unavailable: registrationFailures.map(item => item.owner), registrationFailures, ...stats };
    },
    async save(id: string, revision: number, changes: Overrides, actor: string) {
      const entry = find(id, revision);
      const updated = plan(entry.defaults, changes);
      const settings = await repo.update(id, revision, changes, actor);
      if (!settings) throw stale();
      // 提交后撤销注册不会撤回持久化计划。确认已保存，但不能把旧游标写回新注册。
      if (entries.get(id) !== entry) return { revision: settings.revision };
      // 数据库写入期间 tick 可能已消费本分钟。只改超时时保留实时游标，换计划也不能倒退。
      const next = updated.enabled === entry.enabled && updated.cron === entry.cron ? entry.next :
        updated.enabled ? updated.clock.nextRun(new Date(Math.max(Date.now(), entry.consumed))) : null;
      Object.assign(entry, updated, { settings, next });
      return { revision: settings.revision };
    },
    extensionEnabled(ownerId: string, key: string) {
      for (const { provider, task, enabled } of entries.values())
        if (provider.source === "extension" && provider.ownerId === ownerId && task.key === key) return enabled;
    },
    manual(id: string, revision: number, actor: string, signal: AbortSignal) {
      return launch(find(id, revision), new Date(), { actorId: actor, signal });
    },
    history: repo.history,
    stop: workers.stop,
    close: workers.close,
  };
}
export type Registry = ReturnType<typeof registry>;
