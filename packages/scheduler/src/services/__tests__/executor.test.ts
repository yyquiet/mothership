import { expect, test } from "bun:test";
import type { Run } from "../../../contracts";
import { publicRun, type RunResult } from "../errors";
import { executor } from "../executor";

function run(): Run {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), taskId: "reports", owner: "报表", ownerId: "reports", source: "builtin", key: "daily",
    title: "日报", version: "1", trigger: "scheduled", actorId: null, scheduledAt: now, startedAt: now,
    finishedAt: null, status: "running", reason: null };
}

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
  expect(history.get(next.id)).toMatchObject({ status: "success", reason: null, reasonCode: null });
  unavailable = false;
  worker.reconcile(start + 67_000);
  await Bun.sleep(0);
  expect(history.get(original.id)).toMatchObject({ status: "failed", reason: "任务执行失败，请检查配置与授权",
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
      expect(inserted.at(-1)).toMatchObject({ status: "skipped", reason, reasonCode, startedAt: null });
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
    { status: "cancelling", reason: "已超时，等待退出", reasonCode: "SCHEDULER_TIMEOUT_PENDING", finishedAt: null },
    { status: "timeout", reason: "超过执行时限", reasonCode: "SCHEDULER_TIMEOUT", finishedAt: expect.any(String) },
  ]);
});

test("历史不从文案补码，错误码只按状态白名单校验且与文案解耦", () => {
  const record: Run = { ...run(), status: "interrupted", reason: "服务中断，未自动重试" };
  for (const reasonCode of [null, undefined, "SCHEDULER_CANCELLING", "UNKNOWN"]) {
    expect(publicRun({ ...record, reasonCode })).toMatchObject({ reason: record.reason, reasonCode: null });
  }
  expect(publicRun({ ...record, reasonCode: "SCHEDULER_INTERRUPTED" }).reasonCode).toBe("SCHEDULER_INTERRUPTED");
  expect(publicRun({ ...record, reason: "文案已调整", reasonCode: "SCHEDULER_INTERRUPTED" }))
    .toMatchObject({ reason: null, reasonCode: "SCHEDULER_INTERRUPTED" });
  expect(publicRun({ ...record, reason: "private-handler" }).reason).toBeNull();
  expect(publicRun({ ...record, status: "success", reasonCode: "SCHEDULER_TIMEOUT_PENDING" }))
    .toMatchObject({ reason: null, reasonCode: null });
});
