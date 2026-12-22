import { outcome, SchedulerError, type RunResult } from "./errors";
import type { Run, Source, Trigger } from "../../contracts";
import type { Reinstall, Repository } from "../repositories/schedules";

export interface Execution {
  runId: string;
  actorId?: string;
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
    /** 准入期间仅锁定同一任务，不占执行配额。手动预检通过后仍在派发前复核。 */
    admit?(runId: string, actorId: string | undefined, signal: AbortSignal): Promise<boolean>;
    execute(context: Execution): Promise<void> | void;
  }[];
}
type Slot = {
  run: Run;
  controller: AbortController;
  saved: Promise<void>;
  done: Promise<void>;
  cancelling?: Promise<void>;
  outcome?: "timeout" | "cancelled";
  settled: boolean;
  executing: boolean;
};

const capacity = 4;

/** 同键锁覆盖入库、准入和执行。已派发的处理器必须退出后才能归还执行位置。 */
export function executor(repo: Pick<Repository, "insert" | "finish">) {
  const slots = new Map<string, Slot>();
  let executing = 0;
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
  function cancel(slot: Slot, target: "timeout" | "cancelled") {
    if (slot.settled || slot.outcome) return;
    slot.outcome = target;
    slot.controller.abort();
    // 先撤销能力；入库前发出的停止不能先于 INSERT 写入取消状态。
    const waiting = outcome(target === "timeout" ? "SCHEDULER_TIMEOUT_PENDING" : "SCHEDULER_CANCELLING");
    slot.cancelling = slot.saved.then(() => repo.finish(slot.run.id, waiting, null))
      .catch(() => console.warn("调度取消状态保存失败"));
  }
  async function execute(slot: Slot, seconds: number, handler: Provider["tasks"][number]["execute"],
    admit?: Provider["tasks"][number]["admit"]) {
    const { run, controller } = slot;
    const timer = setTimeout(() => cancel(slot, "timeout"), seconds * 1000);
    let failure: RunResult | undefined;
    try {
      controller.signal.throwIfAborted();
      if (admit) {
        const allowed = await admit(run.id, run.actorId ?? undefined, controller.signal);
        controller.signal.throwIfAborted();
        if (!allowed) failure = outcome("SCHEDULER_DEPENDENCY_BLOCKED");
        else if (executing >= capacity) failure = outcome("SCHEDULER_CONCURRENCY_LIMIT");
        else {
          slot.executing = true;
          executing++;
        }
      }
      if (slot.executing) await handler({ runId: run.id, ...(run.actorId && { actorId: run.actorId }), trigger: run.trigger, scheduledAt: run.scheduledAt, signal: controller.signal });
    } catch (error) {
      failure = error instanceof SchedulerError && error.code === "SCHEDULER_DEPENDENCY_BLOCKED"
        ? outcome(error.code) : outcome("SCHEDULER_FAILED");
    } finally {
      clearTimeout(timer);
      slot.settled = true;
      controller.abort();
    }
    const finishedAt = new Date().toISOString();
    await slot.cancelling;
    const final: RunResult = slot.outcome === "timeout" ? outcome("SCHEDULER_TIMEOUT")
      : slot.outcome === "cancelled" ? outcome("SCHEDULER_CANCELLED")
      : failure ?? { status: "success", reasonCode: null };
    const result: Pending["result"] = [run.id, final, finishedAt];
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
    async launch(run: Run, seconds: number, handler: Provider["tasks"][number]["execute"],
      admit?: Provider["tasks"][number]["admit"]) {
      if (closed) throw new SchedulerError(409, "调度中心正在关闭", "SCHEDULER_CLOSING");
      if (slots.has(run.taskId) || executing >= capacity) {
        const busy = slots.has(run.taskId);
        const conflict = outcome(busy ? "SCHEDULER_TASK_BUSY" : "SCHEDULER_CONCURRENCY_LIMIT");
        if (run.trigger === "manual")
          throw new SchedulerError(409, busy ? "同一任务正在执行" : "并发任务已达上限", conflict.reasonCode);
        await repo.insert({ ...run, startedAt: null, finishedAt: new Date().toISOString(), ...conflict });
        return;
      }
      const saved = repo.insert(run);
      // 无异步准入的任务仍按调度顺序同步占位，不让 INSERT 完成顺序改变公平性。
      const slot: Slot = { run, controller: new AbortController(), settled: false, saved, done: saved, executing: !admit };
      if (slot.executing) executing++;
      slots.set(run.taskId, slot);
      slot.done = saved.then(() => execute(slot, seconds, handler, admit))
        .catch(() => console.warn("调度记录保存失败，运行 ID：%s", run.id))
        .finally(() => {
          if (slot.executing) executing--;
          slots.delete(run.taskId);
        });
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
      if (runId && (!slot || slot.run.id !== runId || slot.settled)) throw new SchedulerError(409, "本次运行已结束，请刷新", "SCHEDULER_RUN_ENDED");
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
