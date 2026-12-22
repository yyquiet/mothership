import { expect, test } from "bun:test";
import type { Run } from "../../../contracts";
import { publicRun, SchedulerError, type RunResult } from "../errors";
import { executor } from "../executor";

function run(): Run {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), taskId: "reports", owner: "报表", ownerId: "reports", source: "builtin", key: "daily",
    title: "日报", version: "1", trigger: "scheduled", actorId: null, scheduledAt: now, startedAt: now,
    finishedAt: null, status: "running", reasonCode: null };
}

test("慢准入只占同键锁，取消传递到查询，准入完成仍不能超出四个处理器", async () => {
  const results = new Map<string, RunResult>();
  const worker = executor({ async insert() {}, async finish(id, result) { results.set(id, result); } });
  const pending = Promise.withResolvers<boolean>(), release = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const started: string[] = [];
  const handler = async ({ runId }: { runId: string }) => { started.push(runId); await release.promise; };
  const jobs = Array.from({ length: 8 }, (_, i) => ({ ...run(), taskId: String(i) }));
  try {
    for (const job of jobs.slice(0, 4)) await worker.launch(job, 60, handler, async (_, actor, signal) => {
      expect(actor).toBeUndefined();
      signals.push(signal);
      return pending.promise;
    });
    await expect(worker.launch({ ...run(), taskId: "0", trigger: "manual" }, 60, handler)).rejects.toMatchObject({ code: "SCHEDULER_TASK_BUSY" });
    worker.stop("0", jobs[0].id);
    expect(signals[0].aborted).toBe(true);
    for (const job of jobs.slice(4)) await worker.launch(job, 60, handler);
    expect(started).toEqual(jobs.slice(4).map(job => job.id));
    pending.resolve(true);
    await Bun.sleep(0);
    expect(results.get(jobs[0].id)?.reasonCode).toBe("SCHEDULER_CANCELLED");
    for (const job of jobs.slice(1, 4)) expect(results.get(job.id)?.reasonCode).toBe("SCHEDULER_CONCURRENCY_LIMIT");
    expect(started).toHaveLength(4);
  } finally {
    pending.resolve(false);
    release.resolve();
    await worker.close();
  }
});

test("停止早于运行记录提交时，先撤销执行资格，再按顺序记录取消与最终状态", async () => {
  const inserted = Promise.withResolvers<void>();
  const history: string[] = [];
  const worker = executor({
    async insert() { await inserted.promise; history.push("running"); },
    async finish(_, result) { history.push(result.status, result.reasonCode!); },
  });
  const job = run();
  const started = worker.launch(job, 60, () => { history.push("executed"); });
  worker.stop(job.taskId, job.id);
  expect(worker.active(job.taskId)?.status).toBe("cancelling");
  inserted.resolve();
  await started;
  await worker.close();
  expect(history).toEqual(["running", "cancelling", "SCHEDULER_CANCELLING", "cancelled", "SCHEDULER_CANCELLED"]);
});

test("撤销任务先取消，处理器退出前保留同键槽，完成后只写一次取消终态", async () => {
  const started = Promise.withResolvers<AbortSignal>(), leave = Promise.withResolvers<void>();
  const history: RunResult[] = [];
  const worker = executor({ async insert() {}, async finish(_, result) { history.push(result); } });
  const job = run();
  await worker.launch(job, 60, async ({ signal }) => { started.resolve(signal); await leave.promise; });
  const signal = await started.promise;
  const retiring = worker.retire(job.taskId);
  expect(signal.aborted).toBe(true);
  await expect(worker.launch({ ...run(), trigger: "manual" }, 60, () => {})).rejects.toMatchObject({ status: 409 });
  leave.resolve();
  await retiring;
  expect(worker.active(job.taskId)).toBeNull();
  expect(history).toEqual([
    { status: "cancelling", reasonCode: "SCHEDULER_CANCELLING" },
    { status: "cancelled", reasonCode: "SCHEDULER_CANCELLED" },
  ]);
});

test("终态写入失败时释放执行位置，分段重试原结果而不重复执行", async () => {
  const original = run();
  const history = new Map<string, Run>();
  const timestamps: (string | null)[] = [];
  const executed: string[] = [];
  let unavailable = true;
  const worker = executor({
    async insert(record) { history.set(record.id, record); },
    async finish(id, result, finishedAt) {
      if (id === original.id) {
        timestamps.push(finishedAt);
        if (unavailable) throw Error("数据库暂时不可写");
      }
      Object.assign(history.get(id)!, { ...result, finishedAt });
    },
  });
  const execute = ({ runId }: { runId: string }) => { executed.push(runId); if (runId === original.id) throw Error("private-handler"); };
  await worker.launch(original, 60, execute);
  await Bun.sleep(0);
  expect(worker.active(original.taskId)).toBeNull();
  const next = run();
  await worker.launch(next, 60, execute);
  const start = Date.now();
  for (const delay of [1000, 3000, 7000, 8000]) {
    worker.reconcile(start + delay);
    await Bun.sleep(0);
  }
  expect(timestamps).toHaveLength(4);
  expect(history.get(next.id)).toMatchObject({ status: "success", reasonCode: null });
  unavailable = false;
  worker.reconcile(start + 67_000);
  await Bun.sleep(0);
  expect(history.get(original.id)).toMatchObject({ status: "failed",
    reasonCode: "SCHEDULER_FAILED", finishedAt: timestamps[0] });
  expect(new Set(timestamps).size).toBe(1);
  expect(executed).toEqual([original.id, next.id]);
  await worker.close();
});

test("手动冲突不建记录，自动跳过区分同一任务与全局满载", async () => {
  const inserted: Run[] = [];
  const hold = Promise.withResolvers<void>();
  const worker = executor({ async insert(record) { inserted.push(record); }, async finish() {} });
  try {
    for (let i = 0; i < 4; i++) await worker.launch({ ...run(), taskId: String(i) }, 60, () => hold.promise);
    for (const [taskId, reasonCode, reason] of [
      ["0", "SCHEDULER_TASK_BUSY", "同一任务正在执行"],
      ["4", "SCHEDULER_CONCURRENCY_LIMIT", "并发任务已达上限"],
    ]) {
      const task = { ...run(), taskId };
      const before = inserted.length;
      await expect(worker.launch({ ...task, trigger: "manual" }, 60, () => {})).rejects
        .toMatchObject({ status: 409, code: reasonCode, message: reason });
      expect(inserted).toHaveLength(before);
      await worker.launch(task, 60, () => {});
      expect(inserted.at(-1)).toMatchObject({ status: "skipped", reasonCode, startedAt: null });
    }
  } finally {
    hold.resolve();
    await worker.close();
  }
});

test("超时等待不释放槽，迟到的停止和处理器异常不能替换超时结果", async () => {
  const job = run();
  const hold = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const results: (RunResult & { finishedAt: string | null })[] = [];
  const worker = executor({
    async insert() {},
    async finish(_, result, finishedAt) {
      results.push({ ...result, finishedAt });
      waiting.resolve();
    },
  });
  await worker.launch(job, 0.01, async () => { await hold.promise; throw Error("private-handler"); });
  await waiting.promise;
  expect(worker.active(job.taskId)?.status).toBe("cancelling");
  worker.stop(job.taskId, job.id);
  hold.resolve();
  await worker.close();
  expect(results).toEqual([
    { status: "cancelling", reasonCode: "SCHEDULER_TIMEOUT_PENDING", finishedAt: null },
    { status: "timeout", reasonCode: "SCHEDULER_TIMEOUT", finishedAt: expect.any(String) },
  ]);
});

test("任务在派发前发现依赖撤销时记为跳过而非执行失败", async () => {
  const results: RunResult[] = [];
  const worker = executor({ async insert() {}, async finish(_, result) { results.push(result); } });
  await worker.launch(run(), 30, () => { throw new SchedulerError(409, "blocked", "SCHEDULER_DEPENDENCY_BLOCKED"); });
  await worker.close();
  expect(results).toEqual([{ status: "skipped", reasonCode: "SCHEDULER_DEPENDENCY_BLOCKED" }]);
});

test("历史只按状态与错误码白名单校验，与文案解耦", () => {
  const record: Run = { ...run(), status: "interrupted", reasonCode: null };
  for (const reasonCode of [null, "SCHEDULER_CANCELLING", "UNKNOWN"]) {
    expect(publicRun({ ...record, reasonCode }).reasonCode).toBeNull();
  }
  expect(publicRun({ ...record, reasonCode: "SCHEDULER_INTERRUPTED" }).reasonCode).toBe("SCHEDULER_INTERRUPTED");
  expect(publicRun({ ...record, status: "success", reasonCode: "SCHEDULER_TIMEOUT_PENDING" }).reasonCode).toBeNull();
});
