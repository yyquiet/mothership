import { expect, test } from "bun:test";
import { createScheduler } from "@mothership/scheduler";
import { createConsoleExtensions } from "@mothership/console-extensions";
import { pack, z, defineExtension } from "@mothership/console-sdk";
import type { ObjectStore } from "@mothership/oss";
import type { Permissions } from "@mothership/authorization";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const origin = "http://localhost";
const base = "/api/console-extensions";
const manifest = defineExtension({
  key: "retained", name: "保留", host: "^2", version: "1.0.0",
  config: { token: { type: "secret", title: "密钥" } },
  features: { check: { name: "check", requires: ["scheduler"] } },
  capabilities: { scheduler: { purpose: "检查" } },
  contributes: {
  schedules: [{ key: "check", title: "定期检查", feature: "check", cron: "0 2 * * *" }],
  pages: [{ key: "settings", title: "设置" }],
  operations: [
    { key: "write", method: "PUT", input: z.strictObject({}), output: z.strictObject({}) },
    { key: "check", method: "GET", output: z.strictObject({ configured: z.boolean() }) },
  ],
  resources: [{ key: "report", protocol: 1, tool: "report", title: "报表", description: "生成报表", fields: {}, inputs: {} }],
  },
});
const web = "export function register() {}";
const code = `export function activate() {
  return {
    handlers: {
      async write({config}) { await config.update(0,{token:"retained-value"}); return {}; },
      async check({secrets}) { return {configured:await secrets.get("token")==="retained-value"}; },
    },
    schedules: {async check({ actor, config, secrets }) {
      if (actor || config.update || (await config.read()).revision !== 1 || await secrets.get("token") !== "retained-value" || await secrets.get("other"))
        throw Error("retained-value");
    }},
    resources: {report() {return "report";}},
  };
}`;

test.skipIf(!url)(
  "uninstall revokes history before cleanup, retries safely and preserves the installation on trusted re-upload",
  async () => {
    const { client } = openDatabase(url!);
    await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
    await using isolated = await temporaryDatabase(url!, client);
    const objects = new Map<string, Uint8Array>();
    const deleting = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let failedDelete = false;
    let failedRead = false;
    let unknownImpact = false;
    const objectStore: ObjectStore = {
      async put(key, bytes, options) {
        objects.set(key, bytes as Uint8Array);
        return options;
      },
      async read(key) {
        if (failedRead) throw Error("storage-private");
        const bytes = objects.get(key)!;
        return { body: new Response(Buffer.from(bytes)).body!, metadata: { size: bytes.length, contentType: "application/zip" } };
      },
      async *list(prefix) { for (const key of objects.keys()) if (key.startsWith(prefix)) yield key; },
      async head() {
        return null;
      },
      async delete(key) {
        if (failedDelete) {
          deleting.resolve();
          await resume.promise;
          throw Error("storage-private");
        }
        objects.delete(key);
      },
      close() {},
    };
    const permissions: Permissions = {
      "extension.manage": "all",
      "extension.configure": "all",
      "extension.read": "all",
      "extensionResource.read": "all",
      "agent.read": "all",
    };
    const identity = {
      actor: async () => ({ userId: "admin", name: "Admin", email: "user@example.test", platformAdmin: false, permissions }),
      membership: async () => null,
    };
    const deps = {
      db: isolated.db,
      secret: crypto.randomUUID(),
      identity,
      origin,
      objectStore,
      protocols: async () => manifest.contributes.resources,
      impact: async () => ({ resources: 1, versions: 1, grants: 1, references: unknownImpact ? null : 1 }),
    };
    const completed = Promise.withResolvers<void>();
    async function boot(safe = false) {
      const scheduler = createScheduler({ ...deps, enabled: true });
      const extensions = createConsoleExtensions({ ...deps, safe, scheduleEnabled: scheduler.extensionEnabled });
      await extensions.start();
      const providers = await extensions.schedules();
      for (const provider of providers) for (const task of provider.tasks) {
        const execute = task.execute;
        task.execute = context => {
          // 处理器退出后宿主撤销能力；等该信号再重启，避免把正常任务当作在途任务取消。
          context.signal.addEventListener("abort", () => completed.resolve(), { once: true });
          return execute(context);
        };
      }
      await scheduler.start(providers);
      const app = createApp(extensions.plugin, scheduler.plugin);
      return { ...extensions, app, tick: scheduler.tick, async close() { await scheduler.close(); await extensions.close(); } };
    }
    let host = await boot();
    await using finish = { [Symbol.asyncDispose]: () => host.close() };
    async function restart(safe = false) {
      await host.close();
      host = await boot(safe);
    }
    async function call(path: string, method = "GET", body?: unknown, headers?: Record<string, string>) {
      const response = await host.app.handle(
        new Request(origin + path, {
          method,
          headers: { origin, ...(body instanceof FormData ? {} : { "content-type": "application/json" }), ...headers },
          body: body instanceof FormData ? body : JSON.stringify(body),
        }),
      );
      const text = await response.text();
      expect(text).not.toContain("retained-value");
      expect(text).not.toContain("storage-private");
      return { status: response.status, data: JSON.parse(text).data };
    }
    async function upload(bytes: Uint8Array, revision: number, preview = false, configRevision?: number) {
      const body = new FormData();
      body.set("file", new File([Buffer.from(bytes)], "retained.zip"));
      if (!preview) {
        body.set("digest", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
        body.set("revision", String(revision));
        if (configRevision !== undefined) body.set("configRevision", String(configRevision));
      }
      return call(base + "/packages", "POST", body);
    }
    const grouped = (key: string, title: string, version = "1.0.0") =>
      pack(
        {
          name: key, host: "^2",
          key,
          version,
          contributes: { groups: [{ key: "shared", title }],
          pages: [{ key: "reports", title: "报表", group: "shared" }] },
        },
        undefined,
        web,
      );
    const v1 = pack(manifest, code, web);
    const v2 = pack({ ...manifest, version: "2.0.0" }, code, web);
    const first = await upload(v1, 0);
    expect(first.status).toBe(200);
    const id = first.data.id;
    const uninstall = (revision: number, headers?: Record<string, string>) =>
      call(base + "/" + id + "/uninstall", "POST", { revision }, headers);
    const select = (revision: number, digest: string | null) => call(base + "/retained/selection", "PUT", { revision, digest });
    const list = async () => (await call(base)).data.items[0];
    const catalog = async () => (await call(base + "/catalog")).data;
    expect((await uninstall(1)).status).toBe(403);
    permissions["extension.uninstall"] = "all";
    delete permissions["extension.manage"];
    expect((await uninstall(1)).status).toBe(403);
    permissions["extension.manage"] = "all";
    expect((await uninstall(1, { origin: "http://invalid.test" })).status).toBe(403);
    expect((await uninstall(1)).status).toBe(409);
    await restart();
    const [live] = await catalog();
    const operations = "/api/v1/extensions/" + id + "/operations/";
    const headers = { "X-Mothership-Generation": live.generation };
    expect((await call(operations + "write", "PUT", {}, headers)).status).toBe(200);
    const tasks = "/api/scheduler/tasks";
    expect((await call(tasks)).status).toBe(403);
    permissions["scheduler.read"] = "all";
    const plans = async () => (await call(tasks)).data.tasks;
    const [job] = await plans();
    expect(job).toMatchObject({ enabled: true, overrides: { enabled: null } });
    const taskPath = tasks + "/" + job.id;
    const override = { revision: job.revision, enabled: true, cron: "0 6 * * *", timeoutSeconds: null };
    expect((await call(taskPath, "PUT", override)).status).toBe(403);
    expect((await call(taskPath + "/run", "POST", { revision: job.revision })).status).toBe(403);
    expect((await call(taskPath + "/stop", "POST", { runId: crypto.randomUUID() })).status).toBe(403);
    permissions["scheduler.manage"] = permissions["scheduler.run"] = "all";
    expect((await call(taskPath, "PUT", override, { origin: "https://wrong.test" })).status).toBe(403);
    expect((await call(taskPath, "PUT", { ...override, cron: "* * * * * *" })).status).toBe(422);
    const updated = await call(taskPath, "PUT", override);
    expect(updated.status).toBe(200);
    expect((await call(taskPath, "PUT", override)).status).toBe(409);
    expect((await call(taskPath + "/run", "POST", updated.data)).status).toBe(200);
    await completed.promise;
    await restart(true);
    expect(await plans()).toEqual([]);
    expect((await call("/api/scheduler/runs")).data[0]).toMatchObject({ taskId: job.id, status: "success", actorId: "admin" });
    await restart();
    const [beforeUpgrade] = await plans();
    expect((await upload(v2, 0)).status).toBe(409);
    expect((await upload(v2, 1, false, 0)).status).toBe(409);
    expect(objects.size).toBe(1);
    expect((await upload(v2, 1)).status).toBe(200);
    expect(objects.size).toBe(2);
    await restart();
    expect((await plans())[0]).toMatchObject({ id: job.id, version: "2.0.0", enabled: true, cron: override.cron });
    expect((await call(taskPath + "/run", "POST", { revision: beforeUpgrade.revision })).status).toBe(409);
    expect((await call(taskPath, "PUT", { ...override, revision: beforeUpgrade.revision, enabled: false })).status).toBe(409);
    expect((await call("/api/scheduler/runs")).data).toHaveLength(1);
    const [upgraded] = await plans();
    expect(upgraded.enabled).toBe(true);
    const [resource] = await host.registry();
    const run = async () => resource.run({ definition: {}, input: {}, signal: new AbortController().signal,
      actorId: "admin", requestId: crypto.randomUUID(),
      async authorize() { expect((await host.registry())[0].generation).toBe(resource.generation); } });
    expect(await run()).toBe("report");
    expect((await select(2, null)).status).toBe(200);
    await expect(run()).rejects.toThrow("扩展已停用");
    expect(await plans()).toEqual([]);
    expect(await host.registry()).toEqual([]);
    expect((await call(taskPath + "/run", "POST", { revision: upgraded.revision })).status).toBe(409);
    expect((await uninstall(3)).status).toBe(409);
    await restart(true);
    expect((await uninstall(3)).status).toBe(409);
    await restart();
    expect((await uninstall(2)).status).toBe(409);
    unknownImpact = true;
    expect((await uninstall(3)).status).toBe(409);
    unknownImpact = false;
    failedDelete = true;
    const cleanupRequest = uninstall(3);
    try {
      await Promise.race([
        deleting.promise,
        cleanupRequest.then(() => {
          throw Error("expected a cleanup attempt");
        }),
      ]);
      expect((await upload(v2, 4)).status).toBe(409);
    } finally {
      resume.resolve();
    }
    expect((await cleanupRequest).data.cleanupPending).toBe(true);
    expect(await list()).toMatchObject({
      id,
      uninstalled: true,
      cleanupPending: true,
      desired: null,
      running: null,
      history: [{ digest: live.digest, available: false }, { available: false }],
    });
    expect((await call("/api/v1/extensions/" + id + "/assets/" + live.digest)).status).toBe(404);
    expect((await call(operations + "check", "GET", undefined, headers)).status).toBe(404);
    expect((await select(4, live.digest)).status).toBe(409);
    expect((await upload(v1, 4)).status).toBe(409);
    failedDelete = false;
    await restart();
    expect((await uninstall(4)).status).toBe(200);
    expect(objects.size).toBe(0);
    expect((await uninstall(4)).status).toBe(200);
    expect(await list()).toMatchObject({ id, cleanupPending: false, uninstalled: true });
    expect(await host.registry()).toEqual([]);
    expect((await select(4, live.digest)).status).toBe(409);
    const v3 = { ...manifest, version: "3.0.0" };
    for (const incompatible of [
      pack(manifest, code + "\n", web),
      pack({ ...v3, config: { token: { type: "string", title: "密钥" } } }, code, web),
      pack({ ...v3, config: {} }, code, web),
      pack({ ...v3, contributes: { ...v3.contributes, resources: [] } }, code, web),
      pack({ ...v3, contributes: { ...v3.contributes, resources: [{ ...manifest.contributes.resources[0], protocol: 2 }] } }, code, web),
    ]) {
      expect((await upload(incompatible, 4, true)).status).toBe(409);
      expect((await upload(incompatible, 4)).status).toBe(409);
      expect(objects.size).toBe(0);
    }
    failedRead = true;
    expect((await upload(v2, 4)).status).toBe(503);
    expect(objects.size).toBe(0);
    expect(await list()).toMatchObject({ id, uninstalled: true, revision: 4 });
    // Failed compensation for a new, untrusted digest must also be retryable, without adding a historical release.
    failedDelete = true;
    expect((await upload(pack(v3, code, web), 4)).status).toBe(503);
    expect((await list()).cleanupPending).toBe(true);
    expect((await list()).history).toHaveLength(2);
    failedDelete = false;
    expect((await uninstall(4)).data.cleanupPending).toBe(false);
    expect(objects.size).toBe(0);
    failedRead = false;
    expect((await upload(v2, 4)).data.id).toBe(id);
    expect(await list()).toMatchObject({ id, uninstalled: false, history: [{ available: false }, { available: true }] });
    expect((await uninstall(4)).status).toBe(409);
    expect((await select(5, live.digest)).status).toBe(409);
    expect(objects.size).toBe(1);
    await restart();
    const [paused] = await plans();
    expect(paused).toMatchObject({ id: job.id, enabled: false, cron: override.cron, next: null });
    expect((await list()).features.check).toMatchObject({ status: "blocked", dependencies: [{ issues: ["schedulerOff"], disabledTasks: ["check"] }] });
    expect((await call(taskPath + "/run", "POST", { revision: paused.revision })).status).toBe(200);
    expect((await call(taskPath + "/run", "POST", { revision: upgraded.revision })).status).toBe(409);
    expect((await call(taskPath, "PUT", { revision: paused.revision, enabled: null, cron: null, timeoutSeconds: null })).status).toBe(200);
    await restart();
    expect((await plans())[0]).toMatchObject({ enabled: true, cron: "0 2 * * *" });
    const [restored] = await catalog();
    expect(restored.id).toBe(id);
    expect(restored.generation).not.toBe(live.generation);
    expect(
      (await call(operations + "check", "GET", undefined, { "X-Mothership-Generation": restored.generation })).data.configured,
    ).toBe(true);

    // A failed verification must not delete a healthy artifact. An exact trusted upload can repair corruption.
    failedRead = true;
    expect((await upload(v2, 5)).status).toBe(503);
    expect(objects.size).toBe(1);
    failedRead = false;
    const objectKey = "console-extensions/" + restored.digest + ".zip";
    objects.get(objectKey)![0] ^= 1;
    expect((await upload(v2, 5)).status).toBe(200);
    expect(objects.get(objectKey)).toEqual(v2);

    // 卸载后直接重装新版：确认时看到的旧任务和首次出现的任务都不能自动运行。
    expect((await select(5, null)).status).toBe(200);
    await restart();
    expect((await uninstall(6)).status).toBe(200);
    const reinstalled = { ...v3, contributes: { ...v3.contributes, schedules: [...manifest.contributes.schedules,
      { key: "new-at-reinstall", title: "重装新增", feature: "check", cron: "* * * * *", enabled: true }] } };
    const reinstalledCode = code.replace("schedules: {", 'schedules: {"new-at-reinstall"(){},');
    const bundle = pack(reinstalled, reinstalledCode, web);
    expect(await list()).toMatchObject({ uninstalled: true });
    expect((await upload(bundle, 7, true)).data.manifest.schedules).toMatchObject(reinstalled.contributes.schedules);
    expect((await upload(bundle, 7)).status).toBe(200);
    await restart();
    expect(await plans()).toMatchObject([
      { id: job.id, enabled: false, next: null },
      { key: "new-at-reinstall", defaults: { enabled: true }, enabled: false, overrides: { enabled: false }, next: null },
    ]);
    await host.tick(Date.now() + 60_000);
    expect((await call("/api/scheduler/runs")).data).toMatchObject([
      { trigger: "manual", taskId: job.id }, { trigger: "manual", taskId: job.id },
    ]);

    // A conflict introduced after preview must also be rejected at confirmation and rollback.
    const a = grouped("first-owner", "业务");
    const b = grouped("other-owner", "工具");
    expect((await upload(b, 0, true)).status).toBe(200);
    const prior = (await upload(a, 0, true)).data.digest;
    expect((await upload(a, 0)).status).toBe(200);
    expect((await upload(b, 0, true)).status).toBe(409);
    expect((await upload(b, 0)).status).toBe(409);
    expect(objects.size).toBe(2);
    expect((await upload(grouped("first-owner", "工具", "2.0.0"), 1)).status).toBe(200);
    expect((await upload(b, 0)).status).toBe(200);

    // 重装事件仍存在，后续版本首次注册的新键不能继承旧键的暂停覆盖。
    const expanded = pack({ ...reinstalled, version: "4.0.0", contributes: { ...reinstalled.contributes, schedules: [...reinstalled.contributes.schedules,
      { key: "added", title: "新任务", feature: "check", cron: "0 3 * * *" },
      { key: "optional", title: "可选任务", feature: "check", cron: "0 4 * * *", enabled: false }] } },
      reinstalledCode.replace("schedules: {", "schedules: {added(){},optional(){},"), web);
    expect((await upload(expanded, 8)).status).toBe(200);
    await restart();
    const afterUpgrade = await plans();
    expect(afterUpgrade).toMatchObject([{ key: "check", enabled: false }, { key: "new-at-reinstall", enabled: false },
      { key: "added", enabled: true, overrides: { enabled: null } }, { key: "optional", enabled: false, overrides: { enabled: null } }]);
    expect((await call(base + "/first-owner/selection", "PUT", { revision: 2, digest: prior })).status).toBe(409);

    // 重装和升级之间未重启时，两批新任务会同时首次入库，但只有重装包中的任务应暂停。
    expect((await select(9, null)).status).toBe(200);
    await restart();
    expect((await uninstall(10)).status).toBe(200);
    const pending = { ...manifest, version: "5.0.0", contributes: { ...manifest.contributes, schedules: [...manifest.contributes.schedules,
      { key: "pending", title: "待生效的重装任务", feature: "check", cron: "0 3 * * *" }] } };
    const pendingCode = code.replace("schedules: {", "schedules: {pending(){},");
    expect((await upload(pack(pending, pendingCode, web), 11)).status).toBe(200);
    const next = pack({ ...pending, version: "6.0.0", contributes: { ...pending.contributes, schedules: [...pending.contributes.schedules,
      { key: "later", title: "后续升级任务", feature: "check", cron: "0 4 * * *" }] } },
      pendingCode.replace("schedules: {", "schedules: {later(){},"), web);
    expect((await upload(next, 12)).status).toBe(200);
    await restart();
    expect(await plans()).toMatchObject([
      { key: "check", enabled: false }, { key: "pending", enabled: false, next: null }, { key: "later", enabled: true },
    ]);
  },
  15000,
);
