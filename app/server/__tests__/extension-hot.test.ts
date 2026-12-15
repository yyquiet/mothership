import { expect, test } from "bun:test";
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
    sdk: "^1.1.0",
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
      scheduleSwap: (id, provider) => scheduler.swap(provider, id),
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
      format: 1, key: "hot-other", version: "1.0.0", sdk: "^1.1.0",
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
    const reinstall = await upload(v2, 8);
    expect(reinstall.data).toMatchObject({ applied: true, requiresRestart: false, revision: 9 });
    const restored = (await catalog()).find((entry: { key: string }) => entry.key === "hot-demo")!;
    expect(restored.digest).toBe(current.digest);
    expect((await operation("read", "GET", restored.generation)).data).toEqual({ value: "保留内容" });
    expect((await tasks())[0]).toMatchObject({ version: "2.0.0", enabled: false });
  },
  15000,
);
