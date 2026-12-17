import { expect, test } from "bun:test";
import { registry } from "../../services/registry";
import { taskRoutes } from "../tasks";

test("调度路由区分鉴权、计划校验、旧修订、手动冲突和迟到停止，登记异常不泄露内容", async () => {
  const origin = "http://localhost";
  const id = crypto.randomUUID();
  const held = Promise.withResolvers<void>();
  const service = registry({
    async recover() {}, async clean() {}, async insert() {}, async finish() {},
    async register(_, ownerId) {
      if (ownerId === "broken") throw Error("private-database");
      return new Map([["daily", { id, source: "extension" as const, ownerId, key: "daily", revision: 1,
        cron: null, enabled: null, timeoutSeconds: null, reinstall: null, updatedAt: new Date(), updatedBy: null }]]);
    },
    async today() { return { success: 0, failed: 0 }; },
    async latest() { return []; },
    async update() { throw Error("unexpected update"); },
    async history() { throw Error("unexpected query"); },
  });
  const provider = { source: "extension" as const, ownerId: "demo", owner: "Demo", version: "1",
    tasks: [{ title: "Daily", key: "daily", cron: "0 2 * * *", execute: () => held.promise }] };
  await service.start([provider, { ...provider, ownerId: "broken", owner: "Broken" }]);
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
    expect(await call("/run", {}, "http://other.test")).toMatchObject({ status: 403, code: "PERMISSION_DENIED" });
    expect(await call("/run", {})).toMatchObject({ status: 422, code: "SCHEDULER_INVALID_INPUT" });
    expect(await call("", { revision: 1, cron: null, enabled: null, timeoutSeconds: 0 }))
      .toMatchObject({ status: 422, code: "SCHEDULER_INVALID_TIMEOUT" });
    expect(await call("", { revision: 1, cron: "bad", enabled: null, timeoutSeconds: null }))
      .toMatchObject({ status: 422, code: "SCHEDULER_INVALID_CRON" });
    expect(await call("/run", { revision: 2 })).toMatchObject({ status: 409, code: "SCHEDULER_TASK_CHANGED" });
    expect((await call("/run", { revision: 1 })).status).toBe(200);
    expect(await call("/run", { revision: 1 })).toMatchObject({ status: 409, code: "SCHEDULER_TASK_BUSY" });
    expect(await call("/stop", { runId: crypto.randomUUID() })).toMatchObject({ status: 409, code: "SCHEDULER_RUN_ENDED" });
  } finally {
    held.resolve();
    await service.close();
  }
});
