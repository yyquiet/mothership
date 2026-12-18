import type { Run, Source, Trigger } from "../../contracts";
import type { Reinstall, Repository } from "../repositories/schedules";

export interface Execution {
  runId: string;
  trigger: Trigger;
  scheduledAt: string;
  signal: AbortSignal;
}
/** 内置模块用稳定模块键作为 ownerId；外置扩展用安装 ID，不能用版本号代替。 */
export interface Provider {
  source: Source;
  ownerId: string;
  owner: string;
  version: string;
  reinstall?: Reinstall | null;
  /** 由来源持有本次注册的撤销句柄；同键的新注册不受旧句柄影响。 */
  onRegistered?(release: () => Promise<void>): void;
  tasks: {
    key: string; title: string; cron: string; enabled?: boolean; timeoutSeconds?: number;
    execute(context: Execution): Promise<void> | void;
  }[];
}
export class SchedulerError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
type Slot = {
  run: Run;
  controller: AbortController;
  saved: Promise<void>;
  done: Promise<void>;
  cancelling?: Promise<void>;
  outcome?: "timeout" | "cancelled";
  settled: boolean;
};

/** 先占槽再等待数据库。取消只撤销能力，不提前释放槽，防止未响应取消的处理器重入。 */
export function executor(repo: Pick<Repository, "insert" | "finish">) {
  const slots = new Map<string, Slot>();
  let closed = false;
  // 只保留终态写入参数，不保留处理器或业务数据。短重试用尽后每分钟对账一次。
  type Pending = { result: Parameters<Repository["finish"]>; attempts: number; next: number; saving?: Promise<void> };
  const pending = new Map<string, Pending>();
  function retry(item: Pending, now: number) {
    if (item.saving) return item.saving;
    const [id] = item.result;
    item.saving = repo.finish(...item.result).then(() => { pending.delete(id); }, () => {
      item.saving = undefined;
      item.attempts++;
      item.next = now + (item.attempts < 3 ? 1000 * 2 ** item.attempts : 60_000);
      if (item.attempts === 3) console.warn("调度终态待对账，运行 ID：%s", id);
    });
    return item.saving;
  }
  function cancel(slot: Slot, outcome: "timeout" | "cancelled") {
    if (slot.settled || slot.outcome) return;
    slot.outcome = outcome;
    slot.controller.abort();
    // 先撤销能力；入库前发出的停止不能先于 INSERT 写入取消状态。
    const reason = outcome === "timeout" ? "已超时，等待退出" : "等待退出";
    slot.cancelling = slot.saved.then(() => repo.finish(slot.run.id, "cancelling", reason, null))
      .catch(() => console.warn("调度取消状态保存失败"));
  }
  async function execute(slot: Slot, seconds: number, handler: Provider["tasks"][number]["execute"]) {
    const { run, controller } = slot;
    const timer = setTimeout(() => cancel(slot, "timeout"), seconds * 1000);
    let failed = false;
    try {
      controller.signal.throwIfAborted();
      await handler({ runId: run.id, trigger: run.trigger, scheduledAt: run.scheduledAt, signal: controller.signal });
    } catch {
      failed = true;
    } finally {
      clearTimeout(timer);
      slot.settled = true;
      controller.abort();
    }
    const finishedAt = new Date().toISOString();
    await slot.cancelling;
    const status = slot.outcome ?? (failed ? "failed" : "success");
    const reason = { failed: "任务执行失败，请检查配置与授权", timeout: "超过执行时限", cancelled: "已取消", success: null };
    const result: Pending["result"] = [run.id, status, reason[status], finishedAt];
    try {
      await repo.finish(...result);
    } catch {
      pending.set(run.id, { result, attempts: 0, next: Date.now() + 1000 });
      console.warn("调度终态保存失败，将重试写入，运行 ID：%s", run.id);
    }
  }
  return {
    reconcile(now: number) {
      for (const item of pending.values()) if (item.next <= now) void retry(item, now);
    },
    active(id: string) {
      const slot = slots.get(id);
      return slot ? { id: slot.run.id, status: slot.outcome ? "cancelling" as const : "running" as const } : null;
    },
    async launch(run: Run, seconds: number, handler: Provider["tasks"][number]["execute"]) {
      if (closed) throw new SchedulerError(409, "调度中心正在关闭");
      if (slots.has(run.taskId) || slots.size >= 4) {
        const reason = slots.has(run.taskId) ? "同一任务正在执行" : "并发任务已达上限";
        if (run.trigger === "manual") throw new SchedulerError(409, reason);
        await repo.insert({ ...run, startedAt: null, finishedAt: new Date().toISOString(), status: "skipped", reason });
        return;
      }
      const saved = repo.insert(run);
      const slot: Slot = { run, controller: new AbortController(), settled: false, saved, done: saved };
      slots.set(run.taskId, slot);
      slot.done = saved.then(() => execute(slot, seconds, handler))
        .catch(() => console.warn("调度记录保存失败，运行 ID：%s", run.id))
        .finally(() => slots.delete(run.taskId));
      await saved;
      return { id: run.id };
    },
    async retire(id: string) {
      const slot = slots.get(id);
      if (!slot) return;
      cancel(slot, "cancelled");
      await slot.done;
    },
    stop(id: string, runId?: string) {
      const slot = slots.get(id);
      if (runId && (!slot || slot.run.id !== runId || slot.settled)) throw new SchedulerError(409, "本次运行已结束，请刷新");
      if (slot) cancel(slot, "cancelled");
    },
    async close() {
      closed = true;
      for (const slot of slots.values()) cancel(slot, "cancelled");
      await Promise.all([...slots.values()].map(slot => slot.done));
      await Promise.all(Array.from(pending.values(), item => retry(item, Date.now())));
      for (const id of pending.keys()) console.warn("关停时未能保存调度终态，运行 ID：%s", id);
    },
  };
}
