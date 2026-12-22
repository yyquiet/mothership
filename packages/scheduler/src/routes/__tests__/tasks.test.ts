import { expect, test } from "bun:test";
import { registry } from "../../services/registry";
import { taskRoutes } from "../tasks";

test("调度路由区分鉴权、计划校验、旧修订、手动冲突和迟到停止，登记异常不泄露内容", async () => {
  const origin = "http://localhost";
  const id = crypto.randomUUID();
  const held = Promise.withResolvers<void>();
  const updating = Promise.withResolvers<void>(), commit = Promise.withResolvers<void>();
  let retire!: () => Promise<void>;
  const service = registry({
    async recover() {}, async clean() {}, async insert() {}, async finish() {},
    async register(_, ownerId) {
      if (ownerId === "broken") throw Error("private-database");
      return new Map([["daily", { id, source: "extension" as const, ownerId, key: "daily", revision: 1,
        cron: null, enabled: null, timeoutSeconds: null, reinstall: null, updatedAt: new Date(), updatedBy: null }]]);
    },
    async today() { return { success: 0, failed: 0 }; },
    async latest() { return []; },
    async update(id, revision, changes, actor) {
      updating.resolve();
      await commit.promise;
      return { id, source: "extension" as const, ownerId: "demo", key: "daily", revision: revision + 1,
        ...changes, reinstall: null, updatedAt: new Date(), updatedBy: actor };
    },
    async history() { throw Error("unexpected query"); },
  });
  const provider = { source: "extension" as const, ownerId: "demo", owner: "Demo", version: "1",
    tasks: [{ title: "Daily", key: "daily", cron: "0 2 * * *", execute: () => held.promise }] };
  await service.start([{ ...provider, onRegistered: release => { retire = release; } }, { ...provider, ownerId: "broken", owner: "Broken" }]);
  const permissions = { "scheduler.read": "all", "scheduler.manage": "all", "scheduler.run": "all" } as const;
  const identity = { actor: async () => ({ userId: "admin", permissions }) };
  const app = taskRoutes({ identity, origin, enabled: true }, service);
  async function call(action: string, input: unknown, source = origin) {
    const response = await app.handle(new Request(origin + "/api/scheduler/tasks/" + id + action, {
      method: action ? "POST" : "PUT", headers: { origin: source, "Content-Type": "application/json" }, body: JSON.stringify(input),
    }));
    return { status: response.status, ...await response.json() };
  }
  try {
    const overview = await service.overview();
    expect(overview.unavailable).toEqual(["Broken"]);
    expect(overview.registrationFailures).toMatchObject([{ owner: "Broken", code: "SCHEDULER_REGISTRATION_FAILED" }]);
    expect(JSON.stringify(overview)).not.toContain("private");
    expect(await call("/run", {}, "http://other.test")).toMatchObject({ status: 403, code: "INVALID_ORIGIN" });
    expect(await call("/run", {})).toMatchObject({ status: 422, code: "SCHEDULER_INVALID_INPUT" });
    expect(await call("", { revision: 1, cron: null, enabled: null, timeoutSeconds: 0 }))
      .toMatchObject({ status: 422, code: "SCHEDULER_INVALID_TIMEOUT" });
    expect(await call("", { revision: 1, cron: "bad", enabled: null, timeoutSeconds: null }))
      .toMatchObject({ status: 422, code: "SCHEDULER_INVALID_CRON" });
    expect(await call("/run", { revision: 2 })).toMatchObject({ status: 409, code: "SCHEDULER_TASK_CHANGED" });
    expect((await call("/run", { revision: 1 })).status).toBe(200);
    expect(await call("/run", { revision: 1 })).toMatchObject({ status: 409, code: "SCHEDULER_TASK_BUSY" });
    expect(await call("/stop", { runId: crypto.randomUUID() })).toMatchObject({ status: 409, code: "SCHEDULER_RUN_ENDED" });
    // 撤销期间已进入数据库的保存应返回新修订，但该修订不能再用于操作被撤销的任务。
    const plan = { revision: 1, cron: null, enabled: false, timeoutSeconds: 90 };
    const saving = call("", plan);
    await updating.promise;
    held.resolve();
    const retired = retire();
    commit.resolve();
    expect(await saving).toMatchObject({ status: 200, revision: 2 });
    await retired;
    expect((await service.overview()).tasks).toEqual([]);
    expect(await call("", { ...plan, revision: 2 })).toMatchObject({ status: 409, code: "SCHEDULER_TASK_CHANGED" });
  } finally {
    held.resolve();
    await service.close();
  }
});
