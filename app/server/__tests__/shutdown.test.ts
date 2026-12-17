import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { finishAppShutdown } from "../shutdown";

test("shutdown waits for pending work and closes storage and the database before reporting a failure", async () => {
  const failure = new Error("HTTP shutdown failed");
  const events: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const result = finishAppShutdown([
    async () => { throw failure; },
    async () => { await pending; events.push("worker finished"); },
  ], () => { events.push("storage closed"); }, async () => { events.push("database closed"); })
    .catch((error: unknown) => { events.push("failure reported"); return error; });

  try {
    await Bun.sleep(0);
    expect(events).toEqual([]);
  } finally {
    finish();
  }
  expect(await result).toBe(failure);
  expect(events).toEqual(["worker finished", "storage closed", "database closed", "failure reported"]);
});

test("a synchronous storage close failure still closes the database", async () => {
  const failure = new Error("Storage close failed");
  let closed = false;
  const result = finishAppShutdown([], () => { throw failure; }, async () => { closed = true; });
  await expect(result).rejects.toBe(failure);
  expect(closed).toBe(true);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(signal + " 在任务或终态写入无法退出时按期限关闭进程", () => {
    // 在独立进程里发送真实信号，避免替换测试进程的退出函数或信号监听器。
    const child = spawnSync(process.execPath, ["-e", `
      import { shutdownHandler } from "${import.meta.resolve("../shutdown.ts")}";
      const exit = shutdownHandler(() => new Promise(() => {}), 40);
      process.once("${signal}", exit);
      setInterval(() => {}, 1000);
      process.kill(process.pid, "${signal}");
    `], { timeout: 2500, killSignal: "SIGKILL", encoding: "utf8" });
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("控制台关闭超时");
  });
}
