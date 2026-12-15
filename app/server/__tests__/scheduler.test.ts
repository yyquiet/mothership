import { expect, test } from "bun:test";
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
  async function call(path: string, input?: unknown) {
    const response = await app.handle(new Request(origin + "/api/scheduler/" + path, { method: input ? "POST" : "GET",
      headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(input) }));
    const text = await response.text();
    expect(text).not.toContain("confidential");
    return { status: response.status, ...JSON.parse(text) };
  }
  const overview = async () => (await call("tasks")).data as Overview;
  const [daily, error] = (await overview()).tasks;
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
    const { data } = await (await post("run", { revision: daily.revision })).json();
    expect((await post("stop", { runId: crypto.randomUUID() })).status).toBe(409);
    expect(stopped).toBe(false);
    expect((await post("stop", { runId: data.id })).status).toBe(200);
    expect(stopped).toBe(true);
  } finally { waiting.resolve(); await next.close(); }
  expect((await call("runs?status=cancelled")).data[0].taskId).toBe(daily.id);
}, 10000);
