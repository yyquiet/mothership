import { expect, setSystemTime, test } from "bun:test";
import { sql } from "drizzle-orm";
import { createScheduler, type Provider } from "@mothership/scheduler";
import type { Overview, Run } from "@mothership/scheduler/contracts";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const origin = "http://localhost";

test.skipIf(!url)("内置调度按北京时间触发，不补跑、不重入；超时和手动取消等到处理器退出才解锁", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const permissions = { "scheduler.read": "all", "scheduler.run": "all" } as const;
  const identity = { actor: async () => ({ userId: "operator", permissions }) };
  const deps = { db: isolated.db, origin, identity };
  const disabled = createApp(createScheduler({ ...deps, enabled: false }).plugin);
  expect((await disabled.handle(new Request(origin + "/api/scheduler/tasks"))).status).toBe(404);
  const hold = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const provider: Provider = { source: "builtin", owner: "内置报表", ownerId: "reports", version: "1", tasks: [
    { key: "daily", title: "日报", cron: "0 8 * * *", timeoutSeconds: 1, async execute({ signal }) {
      signals.push(signal);
      signal.addEventListener("abort", () => aborted.resolve());
      await hold.promise;
    } },
    { key: "error", title: "异常", cron: "0 8 * * *", enabled: false, execute() { throw Error("confidential"); } },
  ] };
  const scheduler = createScheduler({ ...deps, enabled: true });
  await scheduler.start([provider]);
  await using close = { async [Symbol.asyncDispose]() { hold.resolve(); await scheduler.close(); } };
  const app = createApp(scheduler.plugin);
  async function call(path: string, input?: unknown, source = origin) {
    const response = await app.handle(new Request(origin + "/api/scheduler/" + path, { method: input ? "POST" : "GET",
      headers: { origin: source, "Content-Type": "application/json" }, body: JSON.stringify(input) }));
    const text = await response.text();
    expect(text).not.toContain("confidential");
    return { status: response.status, ...JSON.parse(text) };
  }
  const overview = async () => (await call("tasks")).data as Overview;
  const [daily, error] = (await overview()).tasks;
  expect(await call(`tasks/${daily.id}/run`, { revision: daily.revision }, "https://other.test"))
    .toMatchObject({ status: 403, error: { code: "INVALID_ORIGIN" } });
  expect(daily.next).toEndWith("T00:00:00.000Z");
  expect(error.next).toBeNull();
  const due = Date.parse(daily.next!);
  await scheduler.tick(due + 60000);
  expect(signals).toHaveLength(0);
  await scheduler.tick(due + 86400000);
  expect(signals).toHaveLength(1);
  const path = `tasks/${daily.id}/`;
  expect((await call(path + "run", { revision: daily.revision })).status).toBe(409);
  await scheduler.tick(due + 2 * 86400000);
  expect((await call("runs?status=skipped")).data[0]).toMatchObject({ taskId: daily.id, startedAt: null, trigger: "scheduled" });
  // 这里验证真实超时信号跨数据库请求送达，不能只推进模拟的系统日期。
  await aborted.promise;
  expect((await overview()).tasks[0].active?.status).toBe("cancelling");
  expect((await call(path + "run", { revision: daily.revision })).status).toBe(409);
  hold.resolve();
  expect((await call(`tasks/${error.id}/run`, { revision: error.revision })).status).toBe(200);
  await scheduler.close();
  const history = await call("runs?source=builtin&pageSize=2");
  expect(history.pagination).toMatchObject({ total: 3, pageSize: 2 });
  expect(history.data.map((r: Run) => r.status)).toEqual(["skipped", "timeout"]);
  expect((await call("runs?status=failed")).data[0]).toMatchObject({ actorId: "operator", trigger: "manual" });
  expect((await call("runs?pageSize=101")).status).toBe(422);
  await isolated.db.execute(sql`update scheduler_run set status='running', finished_at=null where status='timeout'`);
  await isolated.db.execute(sql`update scheduler_run set finished_at=now()-interval '31 days' where status='failed'`);
  const next = createScheduler({ ...deps, enabled: true });
  const waiting = Promise.withResolvers<void>();
  let stopped = false;
  provider.tasks[0].execute = async ({ signal }) => {
    signal.addEventListener("abort", () => { stopped = true; waiting.resolve(); });
    await waiting.promise;
  };
  await next.start([provider]);
  const restarted = createApp(next.plugin);
  const post = (action: string, body: unknown) => restarted.handle(new Request(origin + "/api/scheduler/" + path + action,
    { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  try {
    expect((await call("runs?status=failed")).pagination.total).toBe(0);
    expect((await call("runs?status=interrupted")).pagination.total).toBe(1);
    expect((await post("run", { revision: daily.revision })).status).toBe(409);
    const current = await (await restarted.handle(new Request(origin + "/api/scheduler/tasks"))).json();
    const { data } = await (await post("run", { revision: current.data.tasks[0].revision })).json();
    expect((await post("stop", { runId: crypto.randomUUID() })).status).toBe(409);
    expect(stopped).toBe(false);
    expect((await post("stop", { runId: data.id })).status).toBe(200);
    expect(stopped).toBe(true);
  } finally { waiting.resolve(); await next.close(); }
  expect((await call("runs?status=cancelled")).data[0].taskId).toBe(daily.id);
}, 10000);

test.skipIf(!url)("单个来源登记失败不发布部分任务，修复后重启恢复；同分钟轮换执行位置", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const identity = { actor: async () => ({ userId: "reader", permissions: { "scheduler.read": "all" } as const }) };
  const deps = { db: isolated.db, identity, origin, enabled: true };
  const ran: string[] = [];
  const task = (key: string) => ({ key, title: key, cron: "* * * * *", execute() { ran.push(key); } });
  const jobs: Provider = { source: "extension", ownerId: "jobs", owner: "jobs", version: "1", tasks: ["a", "b", "c", "d", "e"].map(task) };
  const broken = { ...jobs, owner: "broken", ownerId: "broken", tasks: [task("one"), task("two")] };
  await isolated.db.execute(sql`alter table scheduler_task add constraint reject_two check (key <> 'two')`);
  const scheduler = createScheduler(deps);
  await using close = { [Symbol.asyncDispose]: () => scheduler.close() };
  await scheduler.start([broken, jobs]);
  const app = createApp(scheduler.plugin);
  const get = async (path: string) => (await (await app.handle(new Request(origin + "/api/scheduler/" + path))).json()).data;
  const overview: Overview = await get("tasks");
  expect(overview.unavailable).toEqual(["broken"]);
  expect(overview.tasks.map(t => t.key)).toEqual(["a", "b", "c", "d", "e"]);
  const due = Date.parse(overview.tasks[0].next!);
  for (let minute = 0; minute < 5; minute++) {
    await scheduler.tick(due + minute * 60_000);
    await waitForIdle(() => get("tasks"));
    expect(new Set(ran.slice(minute * 4)).size).toBe(4);
  }
  await scheduler.close();
  expect(ran.slice(0, 4).sort()).toEqual(["a", "b", "c", "d"]);
  expect((await get("runs?status=skipped")).map((r: Run) => r.key).sort()).toEqual(["a", "b", "c", "d", "e"]);
  await isolated.db.execute(sql`alter table scheduler_task drop constraint reject_two`);
  const restarted = createScheduler(deps);
  await restarted.start([broken, jobs]);
  const restored = createApp(restarted.plugin);
  const result = await (await restored.handle(new Request(origin + "/api/scheduler/tasks"))).json();
  expect(result.data.unavailable).toEqual([]);
  expect(result.data.tasks).toHaveLength(7);
  await restarted.close();
});

// 每轮等处理器和终态写入退出，保证下一分钟只有计划本身在竞争。
async function waitForIdle(overview: () => Promise<Overview>) {
  while ((await overview()).tasks.some(task => task.active)) continue;
}

async function withTasks(tasks: Provider["tasks"], check: (fixture: {
  scheduler: ReturnType<typeof createScheduler>; overview(): Promise<Overview>;
  app: ReturnType<typeof createApp>; db: ReturnType<typeof openDatabase>["db"];
}) => Promise<void>) {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const permissions = { "scheduler.read": "all", "scheduler.manage": "all", "scheduler.run": "all" } as const;
  const identity = { actor: async () => ({ userId: "operator", permissions }) };
  const scheduler = createScheduler({ db: isolated.db, identity, origin, enabled: true });
  await using close = { [Symbol.asyncDispose]: scheduler.close };
  await scheduler.start([{ source: "builtin", ownerId: "reports", owner: "报表", version: "1", tasks }]);
  const app = createApp(scheduler.plugin);
  const overview = async () => (await (await app.handle(new Request(origin + "/api/scheduler/tasks"))).json()).data as Overview;
  await check({ scheduler, overview, app, db: isolated.db });
}

test.skipIf(!url)("计划依赖受限、手动预检后撤权均记录为跳过，预检拒绝不生成运行记录", async () => {
  let executions = 0, manualAllowed = false;
  await withTasks([{ key: "report", title: "报表", cron: "* * * * *",
    async admit(_, actor) {
      if (actor !== "operator" || !manualAllowed) return false;
      manualAllowed = false;
      return true;
    },
    execute() { executions++; },
  }], async ({ scheduler, app, overview }) => {
    const [task] = (await overview()).tasks;
    const run = async () => app.handle(new Request(`${origin}/api/scheduler/tasks/${task.id}/run`, { method: "POST",
      headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ revision: task.revision }) }));
    await scheduler.tick(Date.parse(task.next!));
    await waitForIdle(overview);
    expect((await (await run()).json()).error.code).toBe("SCHEDULER_DEPENDENCY_BLOCKED");
    manualAllowed = true;
    expect((await run()).status).toBe(200);
    await waitForIdle(overview);
    const history = await (await app.handle(new Request(origin + "/api/scheduler/runs"))).json();
    expect(history.data.map((row: Run) => row.reasonCode)).toEqual(["SCHEDULER_DEPENDENCY_BLOCKED", "SCHEDULER_DEPENDENCY_BLOCKED"]);
    expect(executions).toBe(0);
  });
});

test.skipIf(!url)("手动预检期间修改超时，旧确认返回冲突且不派发，重新确认后可执行", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<boolean>();
  let executions = 0;
  await withTasks([{ key: "report", title: "报表", cron: "0 8 * * *", timeoutSeconds: 10,
    async admit() { entered.resolve(); return release.promise; }, execute() { executions++; },
  }], async ({ app, overview }) => {
    const [task] = (await overview()).tasks;
    const path = `${origin}/api/scheduler/tasks/${task.id}`;
    const headers = { origin, "content-type": "application/json" };
    const run = (revision: number) => app.handle(new Request(path + "/run", { method: "POST", headers, body: JSON.stringify({ revision }) }));
    const pending = run(task.revision);
    try {
      await entered.promise;
      const save = await app.handle(new Request(path, { method: "PUT", headers,
        body: JSON.stringify({ ...task.overrides, revision: task.revision, timeoutSeconds: 90 }) }));
      expect(save.status).toBe(200);
    } finally { release.resolve(true); }
    const stale = await pending;
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe("SCHEDULER_TASK_CHANGED");
    const [updated] = (await overview()).tasks;
    expect(updated).toMatchObject({ timeoutSeconds: 90, last: null, active: null });
    expect(executions).toBe(0);
    expect((await run(updated.revision)).status).toBe(200);
    await waitForIdle(overview);
    expect(executions).toBe(1);
  });
});

test.skipIf(!url)("慢检查不会让出已分配的位置，下一轮优先派发上轮满载跳过的任务，取消后不进处理器", async () => {
  const pending = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<AbortSignal>();
  const ran: string[] = [];
  await withTasks(["a", "b", "c", "d", "e"].map(key => ({ key, title: key, cron: "* * * * *",
    async admit(_, __, signal) {
      if (key !== "a") return true;
      started.resolve(signal);
      return pending.promise;
    },
    execute() { ran.push(key); },
  })), async ({ scheduler, overview, app }) => {
    const start = Date.parse((await overview()).tasks[0].next!);
    try {
      await scheduler.tick(start);
      const signal = await started.promise;
      const task = (await overview()).tasks.find(task => task.key === "a")!;
      const response = await app.handle(new Request(`${origin}/api/scheduler/tasks/${task.id}/stop`, { method: "POST",
        headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ runId: task.active!.id }) }));
      expect(response.status).toBe(200);
      expect(signal.aborted).toBe(true);
      // 不等不支持取消的查询返回，取消记录和执行位置就应结清。
      await waitForIdle(overview);
      expect((await overview()).tasks.find(t => t.id === task.id)?.last?.status).toBe("cancelled");
    } finally { pending.resolve(true); }
    await waitForIdle(overview);
    expect(ran.sort()).toEqual(["b", "c", "d"]);
    ran.length = 0;
    await scheduler.tick(start + 60_000);
    await waitForIdle(overview);
    expect(ran.sort()).toEqual(["a", "b", "c", "e"]);
  });
});

test.skipIf(!url)("准入超时后同一任务可再次运行，迟到的准入结果不能派发", async () => {
  const pending = Promise.withResolvers<boolean>();
  const timedOut = Promise.withResolvers<void>();
  const ran: string[] = [];
  let first = true;
  await withTasks([{ key: "slow", title: "报表", cron: "* * * * *", timeoutSeconds: 1,
    async admit(_, __, signal) {
      if (!first) return true;
      first = false;
      signal.addEventListener("abort", () => timedOut.resolve(), { once: true });
      return pending.promise;
    },
    execute({ runId }) { ran.push(runId); },
  }], async ({ scheduler, overview }) => {
    const start = Date.parse((await overview()).tasks[0].next!);
    try {
      await scheduler.tick(start);
      await timedOut.promise;
      await waitForIdle(overview);
      expect((await overview()).tasks[0].last?.reasonCode).toBe("SCHEDULER_TIMEOUT");
      await scheduler.tick(start + 60_000);
      await waitForIdle(overview);
    } finally { pending.resolve(true); }
    const last = (await overview()).tasks[0].last;
    expect(last?.status).toBe("success");
    expect(ran).toEqual([last!.id]);
  });
});

test.skipIf(!url)("手动任务保留提交时间和审计编号，运行时间从预检通过后开始", async () => {
  const submitted = Date.now();
  const started = submitted + 30_000;
  const checks: string[] = [];
  await withTasks([{ key: "manual", title: "手动报表", cron: "0 8 * * *",
    async admit(id) { checks.push(id); setSystemTime(started); return true; }, execute() {},
  }], async ({ app, overview }) => {
    const [task] = (await overview()).tasks;
    try {
      setSystemTime(submitted);
      const response = await app.handle(new Request(`${origin}/api/scheduler/tasks/${task.id}/run`, { method: "POST",
        headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ revision: task.revision }) }));
      expect(response.status).toBe(200);
      await waitForIdle(overview);
      const { last } = (await overview()).tasks[0];
      expect(last).toMatchObject({ scheduledAt: new Date(submitted).toISOString(), startedAt: new Date(started).toISOString(), status: "success" });
      expect(checks).toEqual([last!.id, last!.id]);
    } finally { setSystemTime(); }
  });
});

test.skipIf(!url)("混合周期连续竞争四个位置时，双分钟任务不会饿死", async () => {
  const keys = ["A", "B", "C", "D", "E"];
  const counts = keys.map(() => 0);
  await withTasks(keys.map((key, index) => ({ key, title: key, cron: index < 3 ? "*/2 * * * *" : "* * * * *",
    execute() { counts[index]++; } })), async ({ scheduler, overview }) => {
    const start = Date.parse((await overview()).tasks[0].next!);
    for (let minute = 0; minute < 120; minute++) {
      if (minute === 2) counts.fill(0);
      await scheduler.tick(start + minute * 60_000);
      await waitForIdle(overview);
    }
    expect(counts.slice(0, 3)).toEqual([59, 59, 59]);
    expect(counts[3] + counts[4]).toBe(177);
    expect(Math.abs(counts[3] - counts[4])).toBe(1);
  });
}, 15000);

test.skipIf(!url)("无关的奇数分钟批次不重置偶数分钟的优先顺序", async () => {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  await withTasks(counts.map((_, index) => ({ key: "job" + index, title: "报表", cron: index < 5 ? "*/2 * * * *" : "1-59/2 * * * *",
    execute() { counts[index]++; } })), async ({ scheduler, overview }) => {
    const start = Date.parse((await overview()).tasks[0].next!);
    for (let minute = 0; minute < 10; minute++) {
      await scheduler.tick(start + minute * 60_000);
      await waitForIdle(overview);
    }
    expect(counts).toEqual([4, 4, 4, 4, 4, 5, 5]);
  });
});

test.skipIf(!url)("阻塞保存超时时跨过整分钟，不重复消费已派发的时刻", async () => {
  const dispatched: string[] = [];
  await withTasks([{ key: "job", title: "报表", cron: "* * * * *", execute({ scheduledAt }) { dispatched.push(scheduledAt); } }],
    async ({ scheduler, overview, app, db }) => {
      const [task] = (await overview()).tasks;
      const due = Date.parse(task.next!);
      let save!: Promise<Response>;
      try {
        setSystemTime(due - 20);
        await db.transaction(async tx => {
          // 仅阻塞计划更新，不阻塞运行记录外键检查。观察到 UPDATE 等锁后再推进调度。
          await tx.execute(sql`select id from scheduler_task where id = ${task.id} for no key update`);
          save = app.handle(new Request(origin + "/api/scheduler/tasks/" + task.id, { method: "PUT",
            headers: { origin, "Content-Type": "application/json" },
            body: JSON.stringify({ ...task.overrides, revision: task.revision, timeoutSeconds: 90 }) }));
          const start = performance.now();
          while (true) {
            const [lock] = await tx.execute(sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
            if (lock) break;
            if (performance.now() - start > 3000) throw Error("计划更新未进入等待");
          }
          setSystemTime(due + 300);
          await scheduler.tick(due + 300);
          await waitForIdle(overview);
        });
        expect((await save).status).toBe(200);
        await scheduler.tick(due + 1300);
        await waitForIdle(overview);
        expect(dispatched).toEqual([task.next!]);
        expect((await overview()).tasks[0]).toMatchObject({ timeoutSeconds: 90, next: new Date(due + 60_000).toISOString() });
      } finally { setSystemTime(); }
    });
});

test.skipIf(!url)("调度延迟超过一分钟只派发当前时刻，不补跑更早的任务", async () => {
  const dispatched: string[] = [];
  await withTasks([{ key: "job", title: "报表", cron: "* * * * *", execute({ scheduledAt }) { dispatched.push(scheduledAt); } }],
    async ({ scheduler, overview }) => {
      const first = Date.parse((await overview()).tasks[0].next!);
      await scheduler.tick(first + 61_000);
      await waitForIdle(overview);
      await scheduler.tick(first + 62_000);
      expect(dispatched).toEqual([new Date(first + 60_000).toISOString()]);
      expect((await overview()).tasks[0].next).toBe(new Date(first + 120_000).toISOString());
    });
});
