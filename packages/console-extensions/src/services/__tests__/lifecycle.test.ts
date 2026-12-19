import { expect, test } from "bun:test";
import type { RuntimeCleanup } from "../../../contracts";
import { runtimeCleanup } from "../lifecycle/cleanup";
import { GenerationScope } from "../lifecycle/scope";
import { ExtensionWorker } from "../worker/supervisor";

test("重启时旧进程仍持锁，拒绝同安装启动并保留待清理状态，退出后重试才解锁", async () => {
  const id = crypto.randomUUID();
  const boot = { installationId: id, source: "export function activate(){return {handlers:{}}}", handlers: [], resources: [], schedules: [] };
  const previous = new ExtensionWorker(boot, "previous", async () => false);
  const next = new ExtensionWorker(boot, "next", async () => false);
  const recorded = Promise.withResolvers<void>();
  const states: (RuntimeCleanup | null)[] = [];
  const queue = runtimeCleanup({ async recordCleanup(_, _revision, state) { states.push(state); recorded.resolve(); } });
  try {
    await previous.start();
    queue.start(id, 2, { retries: 0 });
    await recorded.promise;
    expect(states).toEqual([expect.objectContaining({ failure: "worker" })]);
    await expect(next.start()).rejects.toMatchObject({ code: "EXTENSION_ACTIVATION_FAILED" });
    expect((await queue.retry(id, 2, "admin")).code).toBe("EXTENSION_CLEANUP_PROCESS_PENDING");
    await previous.close();
    expect((await queue.retry(id, 2, "admin")).pending).toBe(false);
    expect(states.at(-1)).toBeNull();
  } finally { await Promise.all([previous.close(), next.close(), queue.close()]); }
});

test("超时只隔离本次安装，旧句柄收尾不误删同键新注册，成功释放不重放", async () => {
  const old = new GenerationScope(), next = new GenerationScope(), other = new GenerationScope();
  const leave = Promise.withResolvers<void>();
  const owners = new Map([["report", old.generation], ["other", other.generation]]);
  let stops = 0, disposals = 0;
  old.own("worker", async () => { disposals++; });
  old.own("schedule", async () => {
    stops++;
    await leave.promise;
    if (owners.get("report") === old.generation) owners.delete("report");
  });
  other.own("schedule", async () => { owners.delete("other"); });
  const first = old.retire(10);
  expect(old.signal.aborted).toBe(true);
  expect(() => old.own("schedule", async () => {})).toThrow();
  await other.retire();
  expect(owners.has("other")).toBe(false);
  expect(await first).toBe("schedule");
  owners.set("report", next.generation);
  const again = old.retire();
  leave.resolve();
  expect(await again).toBeUndefined();
  expect(owners.get("report")).toBe(next.generation);
  expect(next.signal.aborted).toBe(false);
  expect([stops, disposals]).toEqual([1, 1]);
});

test("三个自动重试耗尽后仅人工恢复，并发重试共享同一次释放", async () => {
  const scope = new GenerationScope();
  const exhausted = Promise.withResolvers<void>(), resumed = Promise.withResolvers<void>();
  const failures: number[] = [];
  let releases = 0, clean = 0, disposed = 0;
  scope.own("worker", async () => { disposed++; });
  scope.own("storage", async () => {
    if (++releases <= 4) throw Error("private-storage-url");
    await resumed.promise;
  });
  const cleanup = runtimeCleanup({ async recordCleanup(_id, _revision, state) {
    if (!state) clean++;
    else if (state.failure) {
      failures.push(state.retries);
      if (state.nextRetryAt === undefined) exhausted.resolve();
    }
  } }, [1, 1, 1]);
  cleanup.start("a", 1, { retries: 0 }, scope);
  await exhausted.promise;
  await Bun.sleep(0);
  expect(failures).toEqual([0, 1, 2, 3]);
  expect(cleanup.status("a")).toMatchObject({ failure: "storage", retries: 3 });
  expect(JSON.stringify(cleanup.status("a"))).not.toContain("private");
  const manual = [cleanup.retry("a", 1, "admin"), cleanup.retry("a", 1, "admin")];
  resumed.resolve();
  expect((await Promise.all(manual)).map(r => r.pending)).toEqual([false, false]);
  expect([releases, disposed, clean]).toEqual([5, 1, 1]);
  await cleanup.close();
});

test("重启从剩余次数继续，最后一次失败不再排队；中断的初始回执自动恢复", async () => {
  const states: (RuntimeCleanup | null)[] = [];
  const finished = Promise.withResolvers<void>();
  const queue = runtimeCleanup({ async recordCleanup(id, _, state) {
    if (id === "last" && !state) throw Error("db");
    states.push(state);
    if (state?.failure) finished.resolve();
  } });
  queue.start("last", 2, { failure: "database", retries: 2, failedAt: 1, nextRetryAt: 2 });
  queue.start("interrupted", 3, { retries: 0 });
  await finished.promise;
  await queue.close();
  expect(states).toEqual([null, { retries: 3 }, { failure: "database", retries: 3, failedAt: expect.any(Number), nextRetryAt: undefined }]);
});
