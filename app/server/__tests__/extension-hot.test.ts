import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { createConsoleExtensions } from "@mothership/console-extensions";
import { createScheduler } from "@mothership/scheduler";
import { pack } from "@mothership/console-sdk";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import type { Permissions } from "@mothership/authorization";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const origin = "http://localhost";
const base = "/api/console-extensions";
const web = "export function register(){return {pages:{home:()=>null}}}";

function archiveStore(objects: Map<string, Uint8Array>, onPut?: (key: string) => void): ObjectStore {
  return {
    async put(key, bytes, options) {
      objects.set(key, bytes as Uint8Array);
      onPut?.(key);
      return options;
    },
    async read(key) {
      const bytes = objects.get(key);
      if (!bytes) throw new ObjectStoreError("missing", "文件不存在");
      return { body: new Response(Buffer.from(bytes)).body!, metadata: { size: bytes.length, contentType: "application/zip" } };
    },
    async *list(prefix) { for (const key of objects.keys()) if (key.startsWith(prefix)) yield key; },
    async head(key) {
      const bytes = objects.get(key);
      return bytes ? { size: bytes.length, contentType: "application/octet-stream" } : null;
    },
    async delete(key) { objects.delete(key); },
    close() { objects.clear(); },
  };
}

function server(version: string) {
  return `export function activate() {
    return {
      handlers: {
        async configure({ config, input }) { return { revision: await config.update(input.revision, { token: input.token }) }; },
        check({ secrets }) { return { configured: secrets.get("token") === "secret-value" }; },
        echo() { return { version: ${JSON.stringify(version)} }; },
        async save({ storage, input }) { await storage.write("value.txt", input.value); return { saved: true }; },
        async read({ storage }) { return { value: (await storage.read("value.txt")) ?? "" }; },
        async wait({ signal, storage }) {
          await storage.write("waiting", "1");
          await new Promise((resolve, reject) => {
            if (signal.aborted) return reject(new Error("aborted"));
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
          return { ok: true };
        },
        async *live({ signal }) {
          yield { text: "first" };
          await new Promise((resolve, reject) => {
            if (signal.aborted) return reject(new Error("aborted"));
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
          yield { text: "late" };
        },
      },
      schedules: {
        async heartbeat({ signal, storage }) {
          signal.throwIfAborted();
          await storage.write("heartbeat.txt", ${JSON.stringify(version)});
        },
      },
      dispose() {},
    };
  }`;
}

function manifest(version: string, code: string, extra: Record<string, unknown> = {}) {
  return pack({
    format: 1,
    key: "hot-demo",
    version,
    sdk: "^1.2.0", lifecycle: { hotReload: true },
    requires: ["storage", "schedules"],
    config: { token: "secret" },
    pages: [{ key: "home", title: "工作台", area: "work", access: "authenticated" }],
    operations: [
      { key: "configure", method: "PUT", input: { token: "string", revision: "number" }, output: { revision: "number" } },
      { key: "check", method: "GET", output: { configured: "boolean" } },
      { key: "echo", method: "GET", output: { version: "string" } },
      { key: "save", method: "POST", input: { value: "string" }, output: { saved: "boolean" } },
      { key: "read", method: "GET", output: { value: "string" } },
      { key: "wait", method: "POST", input: {}, output: { ok: "boolean" } },
      { key: "live", method: "POST", stream: true, input: {}, output: { text: "string" } },
    ],
    schedules: [{ key: "heartbeat", title: "心跳", cron: "0 2 * * *" }],
    ...extra,
  }, code, web);
}

test.skipIf(!url)(
  "热安装、停用、重装、升级和回退在不重启控制台的情况下完成，并清理在途任务和调度",
  async () => {
    const { client } = openDatabase(url!);
    await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
    await using isolated = await temporaryDatabase(url!, client);
    const objects = new Map<string, Uint8Array>();
    const waitingStarted = Promise.withResolvers<void>();
    const heartbeatWritten = Promise.withResolvers<void>();
    const objectStore = archiveStore(objects, key => {
      if (key.endsWith("/waiting")) waitingStarted.resolve();
      if (key.endsWith("/heartbeat.txt")) heartbeatWritten.resolve();
    });
    const permissions: Permissions = {
      "extension.read": "all",
      "extension.manage": "all",
      "extension.configure": "all",
      "extension.uninstall": "all",
      "scheduler.read": "all",
      "scheduler.manage": "all",
      "scheduler.run": "all",
    };
    const actor = { userId: "owner", name: "Admin", email: "user@example.test", platformAdmin: false, permissions };
    const identity = { actor: async () => actor, membership: async () => null };
    const scheduler = createScheduler({ db: isolated.db, identity, origin, enabled: true });
    const extensions = createConsoleExtensions({
      db: isolated.db,
      secret: crypto.randomUUID(),
      identity,
      origin,
      objectStore,
      scheduleAvailability: scheduler.availability,
      prepareSchedules: scheduler.prepare,
      schedulesReady: scheduler.ready,
    });
    await using dispose = {
      async [Symbol.asyncDispose]() {
        await scheduler.close();
        await extensions.close();
      },
    };
    await extensions.start();
    await scheduler.start(await extensions.schedules());
    const app = createApp(extensions.plugin, scheduler.plugin);
    async function call(path: string, method = "GET", input?: unknown, headers: Record<string, string> = {}) {
      const raw = input instanceof FormData;
      const response = await app.handle(new Request(origin + path, {
        method,
        headers: { origin, ...(raw ? {} : { "content-type": "application/json" }), ...headers },
        body: raw ? input : JSON.stringify(input),
      }));
      const text = await response.text();
      const json = response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : {};
      return { status: response.status, text, data: json.data, error: json.error };
    }
    async function upload(bytes: Uint8Array, revision: number) {
      const form = new FormData();
      form.set("file", new File([Buffer.from(bytes)], "extension.zip"));
      const preview = await call(base + "/packages", "POST", form);
      expect(preview.status).toBe(200);
      form.set("digest", preview.data.digest);
      form.set("revision", String(revision));
      return call(base + "/packages", "POST", form);
    }
    const item = async () => (await call(base)).data.items.find((entry: { key: string }) => entry.key === "hot-demo");
    const catalog = async () => (await call(base + "/catalog")).data;
    const tasks = async () => (await call("/api/scheduler/tasks")).data.tasks;

    const v1 = manifest("1.0.0", server("1.0.0"));
    const first = await upload(v1, 0);
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ applied: true, requiresRestart: false, revision: 1 });
    expect((await item()).running).toBeTruthy();
    expect((await catalog()).map((entry: { key: string }) => entry.key)).toEqual(["hot-demo"]);
    const live = (await catalog())[0];
    const prefix = `/api/v1/extensions/${live.id}`;
    const headers = (generation: string) => ({ "X-Mothership-Generation": generation });
    const operation = (key: string, method: string, generation: string, input?: unknown) =>
      call(`${prefix}/operations/${key}`, method, input, headers(generation));
    expect((await operation("check", "GET", live.generation)).data).toEqual({ configured: false });
    expect((await operation("configure", "PUT", live.generation, { token: "secret-value", revision: 0 })).data).toEqual({ revision: 1 });
    expect((await operation("check", "GET", live.generation)).data).toMatchObject({ configured: true });
    expect((await operation("save", "POST", live.generation, { value: "保留内容" })).data).toEqual({ saved: true });
    expect((await operation("echo", "GET", live.generation)).data).toEqual({ version: "1.0.0" });
    const otherBytes = pack({
      format: 1, key: "hot-other", version: "1.0.0", sdk: "^1.2.0", lifecycle: { hotReload: true },
      pages: [{ key: "home", title: "其他扩展", area: "work", access: "authenticated" }],
      operations: [{ key: "echo", method: "GET", output: { version: "string" } }],
    }, 'export function activate() { return { handlers: { echo: () => ({ version: "other" }) } }; }', web);
    expect((await upload(otherBytes, 0)).data).toMatchObject({ applied: true, requiresRestart: false });
    const other = (await catalog()).find((entry: { key: string }) => entry.key === "hot-other")!;
    expect(other).toBeTruthy();
    const otherEcho = () => call(`/api/v1/extensions/${other.id}/operations/echo`, "GET", undefined, headers(other.generation));
    expect((await otherEcho()).data).toEqual({ version: "other" });

    const [job] = await tasks();
    expect(job).toMatchObject({ key: "heartbeat", version: "1.0.0", cron: "0 2 * * *", enabled: true });
    const override = await call(`/api/scheduler/tasks/${job.id}`, "PUT", { revision: job.revision, enabled: true, cron: "0 6 * * *", timeoutSeconds: null });
    expect(override.status).toBe(200);
    expect((await call(`/api/scheduler/tasks/${job.id}/run`, "POST", { revision: override.data.revision })).status).toBe(200);
    await heartbeatWritten.promise;
    expect(new TextDecoder().decode(objects.get(`console-extension-data/${live.id}/heartbeat.txt`))).toBe("1.0.0");

    // Stream and ordinary operations stay alive until the active generation is revoked.
    const streamResponse = await app.handle(new Request(origin + `${prefix}/operations/live/stream`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers(live.generation) },
      body: "{}",
    }));
    expect(streamResponse.headers.get("content-type")).toStartWith("text/event-stream");
    const reader = streamResponse.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('event: chunk\ndata: {"text":"first"}\n\n');
    const waiting = operation("wait", "POST", live.generation, {});
    await waitingStarted.promise;

    expect((await call(base + "/hot-demo/selection", "PUT", { revision: 1, digest: null })).data).toMatchObject({
      applied: true, requiresRestart: false, revision: 2,
    });
    expect((await catalog()).map((entry: { key: string }) => entry.key)).toEqual(["hot-other"]);
    expect((await otherEcho()).data).toEqual({ version: "other" });
    expect((await reader.read()).value).toContain("event: error");
    expect((await reader.read()).done).toBe(true);
    const stopped = await waiting;
    expect(stopped.status).toBe(503);
    expect(await tasks()).toEqual([]);
    expect((await item()).running).toBeNull();

    // Re-enabling preserves files, configuration and schedule overrides with a fresh generation.
    const enabled = await call(base + "/hot-demo/selection", "PUT", { revision: 2, digest: live.digest });
    expect(enabled.data).toMatchObject({ applied: true, requiresRestart: false, revision: 3 });
    const revived = (await catalog()).find((entry: { key: string }) => entry.key === "hot-demo")!;
    expect(revived.generation).not.toBe(live.generation);
    expect((await call(`${prefix}/operations/echo`, "GET", undefined, headers(live.generation))).status).toBe(409);
    expect((await operation("read", "GET", revived.generation)).data).toEqual({ value: "保留内容" });
    expect((await operation("check", "GET", revived.generation)).data).toMatchObject({ configured: true });
    expect((await tasks())[0]).toMatchObject({ key: "heartbeat", version: "1.0.0", cron: "0 6 * * *", enabled: true });

    // A broken upgrade never replaces the running generation; selecting the old version clears it.
    const broken = await upload(manifest("3.0.0", 'export function activate() { throw Error("private") }'), 3);
    expect(broken.status).toBe(200);
    expect(broken.data).toMatchObject({ applied: false, requiresRestart: false, revision: 4 });
    expect(broken.data.failure).toContain("激活失败");
    expect(broken.data.failure).not.toContain("private");
    expect((await catalog()).find((entry: { key: string }) => entry.key === "hot-demo")!.digest).toBe(live.digest);
    expect((await operation("echo", "GET", revived.generation)).data).toEqual({ version: "1.0.0" });
    expect((await item()).running).toBe(live.digest);
    expect((await item()).desired).not.toBe(live.digest);
    expect((await item()).failure).toContain("激活失败");
    expect((await tasks())[0]).toMatchObject({ version: "1.0.0", cron: "0 6 * * *" });
    expect((await call(base + "/hot-demo/selection", "PUT", { revision: 4, digest: live.digest })).data).toMatchObject({
      applied: true, requiresRestart: false, revision: 5,
    });
    expect((await item()).failure).toBeNull();

    // Successful upgrade swaps generation and serves v2 while keeping extension data and schedule settings.
    const v2 = manifest("2.0.0", server("2.0.0"));
    const upgraded = await upload(v2, 5);
    expect(upgraded.data).toMatchObject({ applied: true, requiresRestart: false, revision: 6 });
    const current = (await catalog()).find((entry: { key: string }) => entry.key === "hot-demo")!;
    expect(current.digest).not.toBe(live.digest);
    expect(current.generation).not.toBe(revived.generation);
    expect((await operation("echo", "GET", revived.generation)).status).toBe(409);
    expect((await operation("echo", "GET", current.generation)).data).toEqual({ version: "2.0.0" });
    expect((await operation("read", "GET", current.generation)).data).toEqual({ value: "保留内容" });
    expect((await operation("check", "GET", current.generation)).data).toMatchObject({ configured: true });
    expect((await tasks())[0]).toMatchObject({ version: "2.0.0", cron: "0 6 * * *", enabled: true });

    // Disable and uninstall finish immediately; reinstalling a compatible package pauses schedules by default.
    expect((await call(base + "/hot-demo/selection", "PUT", { revision: 6, digest: null })).data).toMatchObject({
      applied: true, revision: 7,
    });
    expect((await call(`${base}/${current.id}/uninstall`, "POST", { revision: 7 })).data).toMatchObject({
      cleanupPending: false, revision: 8,
    });
    expect((await item()).uninstalled).toBe(true);
    // json 不支持 ORDER BY。保留审计插入能力，仅让按时间取最新重装标识失败。
    await isolated.db.execute(sql`alter table console_extension_event rename column "at" to original_at`);
    await isolated.db.execute(sql`alter table console_extension_event add column "at" json`);
    try {
      expect((await upload(v2, 8)).data).toMatchObject({ applied: false, revision: 9 });
      expect(await tasks()).toEqual([]);
      expect((await item()).running).toBeNull();
    } finally {
      await isolated.db.execute(sql`alter table console_extension_event drop column "at"`);
      await isolated.db.execute(sql`alter table console_extension_event rename column original_at to "at"`);
    }
    const reinstall = await upload(v2, 9);
    expect(reinstall.data).toMatchObject({ applied: true, requiresRestart: false, revision: 9 });
    const restored = (await catalog()).find((entry: { key: string }) => entry.key === "hot-demo")!;
    expect(restored.digest).toBe(current.digest);
    expect((await operation("read", "GET", restored.generation)).data).toEqual({ value: "保留内容" });
    expect((await tasks())[0]).toMatchObject({ version: "2.0.0", enabled: false });
  },
  15000,
);

test.skipIf(!url)("激活期间写配置、任务回滚和卡住的清理均隔离到单个安装", async () => {
  const { client } = openDatabase(url!);
  await using close = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const db = isolated.db;
  const permissions: Permissions = { "extension.manage": "all", "extension.configure": "all", "extension.read": "all",
    "scheduler.read": "all", "scheduler.manage": "all", "scheduler.run": "all" };
  const identity = { actor: async () => ({ userId: "tester", name: "管理员", email: "test@example.test", platformAdmin: false, permissions }),
    membership: async () => null };
  const deps = { db, identity, origin, secret: crypto.randomUUID(), objectStore: archiveStore(new Map()) };
  const scheduler = createScheduler({ ...deps, enabled: true });
  const host = createConsoleExtensions({ ...deps, scheduleAvailability: scheduler.availability,
    prepareSchedules: scheduler.prepare, schedulesReady: scheduler.ready });
  let closed = false;
  await using dispose = { async [Symbol.asyncDispose]() { if (!closed) { await scheduler.close(); await host.close(); closed = true; } } };
  await host.start();
  await scheduler.start([]);
  const app = createApp(host.plugin, scheduler.plugin);
  async function request(path: string, method = "GET", body?: unknown, generation?: string) {
    const response = await app.handle(new Request(origin + path, { method, headers: { origin,
      ...(!(body instanceof FormData) && { "content-type": "application/json" }),
      ...(generation && { "X-Mothership-Generation": generation }) }, body: body instanceof FormData ? body : JSON.stringify(body) }));
    return { status: response.status, data: (await response.json()).data };
  }
  const upload = async (bytes: Uint8Array, revision: number) => {
    const body = new FormData();
    body.set("file", new File([Buffer.from(bytes)], "hot.zip"));
    body.set("digest", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    body.set("revision", String(revision));
    return request(base + "/packages", "POST", body);
  };
  const tasks = async () => (await request("/api/scheduler/tasks")).data.tasks;
  const catalog = async () => (await request(base + "/catalog")).data;
  const choose = (revision: number, digest: string | null) => request(base + "/hot-demo/selection", "PUT", { revision, digest });
  // 独立闸门避免靠睡眠猜测加载、任务和清理交错的时序。
  const key = crypto.randomUUID();
  const gate = () => ({ started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() });
  const gates = { load: gate(), cleanup: gate(), job: gate() };
  Object.defineProperty(globalThis, key, { value: gates, configurable: true });
  await using release = { async [Symbol.asyncDispose]() {
    for (const g of Object.values(gates)) g.finish.resolve();
    Reflect.deleteProperty(globalThis, key);
  } };
  const pause = (name: keyof typeof gates) => 'const g = globalThis["' + key + '"].' + name + '; g.started.resolve(); await g.finish.promise;';
  const delayed = (version: string) => server(version).replace("function activate() {", "async function activate() {" + pause("load"));
  const v1 = manifest("1.0.0", server("1").replace("dispose() {}", "async dispose() {" + pause("cleanup") + "}")
    .replace("signal.throwIfAborted();", pause("job") + "signal.throwIfAborted();"));
  expect((await upload(v1, 0)).data.applied).toBe(true);
  const [original] = await catalog();
  const update = (revision: number) => request('/api/v1/extensions/' + original.id + '/operations/configure', 'PUT',
    { revision, token: "secret-value" }, original.generation);
  const pending = upload(manifest("2.0.0", delayed("2"), { config: { token: "string" } }), 1);
  await gates.load.started.promise;
  expect((await choose(2, null)).status).toBe(409);
  expect((await update(0)).status).toBe(200);
  gates.load.finish.resolve();
  expect((await pending).data).toMatchObject({ applied: false, failure: "配置字段类型变化，请改用新字段" });
  expect((await catalog())[0].generation).toBe(original.generation);
  const [task] = await tasks();
  const taskPath = "/api/scheduler/tasks/" + task.id;
  const run = (revision: number) => request(taskPath + "/run", "POST", { revision });
  expect((await run(task.revision)).status).toBe(200);
  await gates.job.started.promise;
  const next = manifest("3.0.0", server("3").replace("schedules: {", "schedules: { second() {},"), {
    schedules: ["heartbeat", "second"].map(key => ({ key, title: key, cron: "0 2 * * *" })),
  });
  await db.execute(sql`alter table scheduler_task add constraint reject_second check (key <> 'second')`);
  expect((await upload(next, 2)).data).toMatchObject({ applied: false, revision: 3 });
  expect(await tasks()).toMatchObject([{ version: "1.0.0", revision: task.revision }]);
  expect((await catalog())[0].generation).toBe(original.generation);
  await db.execute(sql`alter table scheduler_task drop constraint reject_second`);
  expect((await upload(next, 3)).data).toMatchObject({ applied: true, revision: 3 });
  await gates.cleanup.started.promise;
  const jobs = await tasks();
  expect(jobs.map((j: { key: string }) => j.key).sort()).toEqual(["heartbeat", "second"]);
  const current = jobs.find((j: { key: string }) => j.key === "heartbeat");
  expect((await run(task.revision)).status).toBe(409);
  expect((await request(taskPath, "PUT", { revision: task.revision, enabled: false, cron: null, timeoutSeconds: null })).status).toBe(409);
  expect((await run(current.revision)).status).toBe(409);
  expect((await request(base)).data.items[0].runtimeCleanup).toContain("清理");
  expect((await choose(3, original.digest)).status).toBe(409);
  const other = manifest("1.0.0", server("other"), { key: "other" });
  expect((await upload(other, 0)).data.applied).toBe(true);
  expect((await request(base + "/other/selection", "PUT", { revision: 1, digest: null })).data.applied).toBe(true);
  gates.cleanup.finish.resolve();
  gates.job.finish.resolve();
  gates.load = gate();
  const compatible = upload(manifest("4.0.0", delayed("4")), 3);
  await gates.load.started.promise;
  const [entry] = await catalog();
  expect((await request('/api/v1/extensions/' + entry.id + '/operations/configure', 'PUT',
    { revision: 1, token: "secret-value" }, entry.generation)).status).toBe(200);
  gates.load.finish.resolve();
  expect((await compatible).data.applied).toBe(true);
  const [latest] = await catalog();
  expect((await request('/api/v1/extensions/' + latest.id + '/operations/check', 'GET', undefined, latest.generation)).data.configured).toBe(true);
  gates.load = gate();
  const denied = upload(manifest("5.0.0", delayed("5")), 4);
  await gates.load.started.promise;
  delete permissions["extension.manage"];
  gates.load.finish.resolve();
  expect((await denied).status).toBe(403);
  expect((await catalog())[0].generation).toBe(latest.generation);
  permissions["extension.manage"] = "all";
  const legacy = manifest("6.0.0", server("6"), { sdk: "1.1.0", lifecycle: undefined });
  expect((await upload(legacy, 5)).data).toMatchObject({ requiresRestart: true, applied: false });
  expect((await catalog())[0].generation).toBe(latest.generation);
  await dispose[Symbol.asyncDispose]();
  const restarted = createConsoleExtensions(deps);
  await using shutdown = { [Symbol.asyncDispose]: restarted.close };
  await restarted.start();
  const after = createApp(restarted.plugin);
  const rollback = await after.handle(new Request(origin + base + "/hot-demo/selection", { method: "PUT",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ revision: 6, digest: latest.digest }) }));
  expect((await rollback.json()).data).toMatchObject({ requiresRestart: true, applied: false });
}, 15000);
