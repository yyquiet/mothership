import { expect, test } from "bun:test";
import type { Run } from "../../../contracts";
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
    async finish(_, status) { history.push(status); },
  });
  const job = run();
  const started = worker.launch(job, 60, () => { history.push("executed"); });
  worker.stop(job.taskId, job.id);
  expect(worker.active(job.taskId)?.status).toBe("cancelling");
  inserted.resolve();
  await started;
  await worker.close();
  expect(history).toEqual(["running", "cancelling", "cancelled"]);
});

test("撤销任务先取消，处理器退出前保留同键槽，完成后只写一次取消终态", async () => {
  const started = Promise.withResolvers<AbortSignal>(), leave = Promise.withResolvers<void>();
  const history: string[] = [];
  const worker = executor({ async insert() {}, async finish(_, status) { history.push(status); } });
  const job = run();
  await worker.launch(job, 60, async ({ signal }) => { started.resolve(signal); await leave.promise; });
  const signal = await started.promise;
  const retiring = worker.retire(job.taskId);
  expect(signal.aborted).toBe(true);
  await expect(worker.launch({ ...run(), trigger: "manual" }, 60, () => {})).rejects.toMatchObject({ status: 409 });
  leave.resolve();
  await retiring;
  expect(worker.active(job.taskId)).toBeNull();
  expect(history).toEqual(["cancelling", "cancelled"]);
});

test("终态写入失败时释放执行位置，分段重试原结果而不重复执行", async () => {
  const original = run();
  const history = new Map<string, Run>();
  const timestamps: (string | null)[] = [];
  const executed: string[] = [];
  let unavailable = true;
  const worker = executor({
    async insert(record) { history.set(record.id, record); },
    async finish(id, status, reason, finishedAt) {
      if (id === original.id) {
        timestamps.push(finishedAt);
        if (unavailable) throw Error("数据库暂时不可写");
      }
      Object.assign(history.get(id)!, { status, reason, finishedAt });
    },
  });
  const execute = ({ runId }: { runId: string }) => { executed.push(runId); };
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
  expect(history.get(next.id)?.status).toBe("success");
  unavailable = false;
  worker.reconcile(start + 67_000);
  await Bun.sleep(0);
  expect(history.get(original.id)).toMatchObject({ status: "success", finishedAt: timestamps[0] });
  expect(new Set(timestamps).size).toBe(1);
  expect(executed).toEqual([original.id, next.id]);
  await worker.close();
});
