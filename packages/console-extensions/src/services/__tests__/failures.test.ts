import { expect, spyOn, test } from "bun:test";
import { ExtensionWorker } from "../worker/supervisor";
import { ObjectStoreError } from "@mothership/oss";
import { maxBytes, pack, z } from "@mothership/console-sdk";
import { checkErrorCodes } from "@mothership/api/contracts";
import { wrapApiResponse } from "@mothership/api/server";
import { createConsoleExtensions, consoleExtensionErrorCodes } from "../../index";
import { activationFailure, publicLoadFailure, type LoadFailure } from "../../errors";
import type { Row } from "../../repositories/installations";
import type { Dependencies } from "../../types";
import { createRuntime } from "../runtime";
import { inspect, readArchive, saveArchive, verifyOrRepairArchive } from "../archive";
import { crc32 } from "node:zlib";
import { invoke } from "../operations";

const origin = "http://localhost";
const actor = { userId: "admin", email: "test@example.test", platformAdmin: false, permissions: { "extension.manage": "all" } } as const;
const deps: Dependencies = {
  db: {} as Dependencies["db"], objectStore: null, origin, secret: "fixture",
  identity: { actor: async () => actor, membership: async () => null },
};

test("扩展包检查保留路由状态、大小参数和请求编号，先校验权限", async () => {
  checkErrorCodes({ consoleExtensionErrorCodes });
  const host = createConsoleExtensions(deps);
  const upload = async (source: string, file?: File) => {
    const body = new FormData();
    body.set("revision", "0");
    if (file) body.set("file", file);
    const request = new Request(origin + "/api/console-extensions/packages", { method: "POST", headers: { origin: source }, body });
    const response = await wrapApiResponse(request, await host.plugin.handle(request));
    const result = await response.json();
    expect(result.requestId).toBe(response.headers.get("X-Request-Id"));
    return { status: response.status, ...result.error };
  };
  try {
    expect(await upload("http://other.test")).toMatchObject({ status: 403, code: "INVALID_ORIGIN" });
    expect(await upload(origin)).toMatchObject({ status: 422, code: "EXTENSION_PACKAGE_SIZE_LIMIT", details: { params: { maxBytes } } });
    const invalid = await upload(origin, new File(["private-input"], "private-name.zip"));
    expect(invalid).toMatchObject({ status: 422, code: "EXTENSION_PACKAGE_INVALID" });
    expect(JSON.stringify(invalid)).not.toContain("private");
    // 改写 SDK 的首个无压缩条目，保持两处 CRC 一致，单独测试清单拒绝原因。
    for (const [original, replacement, code, expectedParams] of [
      ['"description":"demo"', '"description":"    "', "EXTENSION_TOOL_INVALID", undefined],
      ['"format":2', '"format":1', "EXTENSION_SDK_ARCHIVE_FORMAT", undefined],
      ['"name":"Sample"', '"host":"secret"', "EXTENSION_SDK_ARCHIVE_FORMAT", undefined],
      ['"fixture"', '"INVALID"', "EXTENSION_CONTRACT_INVALID", { location: "manifest.json" }],
    ] as const) {
      const resource = { key: "report", title: "Report", description: "demo", tool: "query", protocol: 1, fields: {}, inputs: {} };
      const bytes = Buffer.from(pack({ name: "Sample", key: "fixture", version: "1.0.0",
        contributes: { resources: [resource] } }, "export function activate(){}"));
      const offset = bytes.indexOf(original);
      expect(offset).toBeGreaterThan(0);
      bytes.write(replacement, offset);
      const start = 30 + bytes.readUInt16LE(26);
      const crc = crc32(bytes.subarray(start, start + bytes.readUInt32LE(18)));
      bytes.writeUInt32LE(crc, 14);
      bytes.writeUInt32LE(crc, bytes.readUInt32LE(bytes.length - 6) + 16);
      const result = await upload(origin, new File([bytes], "fixture.zip"));
      expect(result).toMatchObject({ status: 422, code });
      const failure = activationFailure(inspectError(bytes), "EXTENSION_ARCHIVE_READ_FAILED");
      expect(publicLoadFailure(failure)).toEqual({ code, params: expectedParams });
    }
  } finally {
    await host.close();
  }
});

function inspectError(bytes: Uint8Array) {
  try { inspect(bytes); } catch (error) { return error; }
  throw Error("Expected invalid manifest");
}

test("未知码降级为通用激活失败，非法参数与敏感字段不会进入列表", () => {
  expect(publicLoadFailure(null)).toBeNull();
  expect(publicLoadFailure({ code: "UNKNOWN" })).toEqual({ code: "EXTENSION_ACTIVATION_FAILED" });
  expect(publicLoadFailure({ code: "EXTENSION_GROUP_CONFLICT", params: { group: "common" } }))
    .toEqual({ code: "EXTENSION_GROUP_CONFLICT", params: { group: "common" } });
  expect(publicLoadFailure({ code: "EXTENSION_GROUP_CONFLICT", params: { group: "/private-key" } }))
    .toEqual({ code: "EXTENSION_GROUP_CONFLICT" });
  expect(publicLoadFailure({ code: "EXTENSION_SAFE_MODE", params: { group: "private" } }))
    .toEqual({ code: "EXTENSION_SAFE_MODE" });
});

function archives(objects: Map<string, Uint8Array>) {
  return {
    async read(key: string) {
      const bytes = objects.get(key);
      if (key.includes("1".repeat(64))) throw new ObjectStoreError("missing", "private-storage");
      if (!bytes) throw Error("private-storage");
      return { body: new Response(Buffer.from(bytes)).body!, metadata: { size: bytes.length, contentType: "application/zip" } };
    },
  } as Dependencies["objectStore"];
}

test("预检、确认和存储回读绑定原始 ZIP 摘要，包括时间戳", async () => {
  const bytes = pack({ name: "Sample", key: "fixture", version: "1.0.0", contributes: { directory: true } });
  const changed = Buffer.from(bytes);
  changed.writeUInt16LE(1, 10);
  changed.writeUInt16LE(1, changed.readUInt32LE(changed.length - 6) + 12);
  const first = inspect(bytes), second = inspect(changed);
  expect(first.manifest).toEqual(second.manifest);
  expect(second.digest).not.toBe(first.digest);
  const store = archives(new Map([["console-extensions/" + first.digest + ".zip", changed]]));
  await expect(saveArchive(store, changed, first.digest)).rejects.toMatchObject({ code: "EXTENSION_CONFIRMATION_MISMATCH" });
  await expect(readArchive(store, first.digest)).rejects.toMatchObject({ code: "EXTENSION_ARCHIVE_DIGEST_MISMATCH" });
});

test("启动按宿主阶段归类，加载失败不会发布代次，正常包仍可激活", async () => {
  const objects = new Map<string, Uint8Array>();
  const rows: Row[] = [];
  function add(key: string, options: Record<string, unknown> = {}, server?: string) {
    const bytes = pack({ key, name: key, version: "1.0.0", contributes: { directory: true, ...options } }, server);
    const { digest } = inspect(bytes);
    objects.set("console-extensions/" + digest + ".zip", bytes);
    const row: Row = { key, id: key, desired: digest, generation: null, running: null, failure: null,
      revision: 1, configRevision: 0, sealed: null, uninstalled: false, cleanupDigests: [], runtimeCleanup: null };
    rows.push(row);
    return row;
  }
  add("valid");
  add("bad-key").key = "different";
  add("unreadable").desired = "0".repeat(64);
  add("missing").desired = "1".repeat(64);
  const corrupt = add("corrupt");
  objects.set("console-extensions/" + corrupt.desired + ".zip", new Uint8Array([0]));
  add("secret").sealed = "private-key";
  for (const title of ["first", "second"]) add(title, { groups: [{ key: "common", title }] });
  for (const name of ["brand", "other-brand"]) add(name, { appearance: { name } });
  add("broken", { operations: [{ key: "read", method: "GET", output: z.strictObject({}) }] },
    'export function activate(){throw Error("private-plugin")}');
  async function start(safe: boolean) {
    const runtime = createRuntime({ ...deps, safe, objectStore: archives(objects) });
    // Stop at the publication boundary. No database or object storage writes.
    runtime.repo.all = (() => Promise.resolve(rows)) as unknown as typeof runtime.repo.all;

    let failures: ReadonlyMap<string, LoadFailure> = new Map();
    let active: string[] = [];
    runtime.repo.publish = async (_, published, errors) => {
      failures = errors;
      active = published.map(item => item.id);
      for (const item of published) expect(item.generation).toBeTruthy();
    };
    try {
      await runtime.start();
      for (const failure of failures.values()) {
        expect(JSON.stringify(failure)).not.toContain("private");
        expect(publicLoadFailure(failure)).toEqual(failure);
      }
      expect(failures.get("first")).toEqual(safe ? { code: "EXTENSION_SAFE_MODE" } : { code: "EXTENSION_GROUP_CONFLICT", params: { group: "common" } });
      return { active, codes: Object.fromEntries([...failures].map(([id, failure]) => [id, failure.code])) };
    } finally {
      await runtime.close();
    }
  }
  expect(await start(true)).toEqual({ active: [], codes: Object.fromEntries(rows.map(row => [row.id, "EXTENSION_SAFE_MODE"])) });
  expect(await start(false)).toEqual({ active: ["valid", "brand"], codes: {
    "bad-key": "EXTENSION_KEY_MISMATCH", unreadable: "EXTENSION_ARCHIVE_READ_FAILED",
    missing: "EXTENSION_ARCHIVE_MISSING", corrupt: "EXTENSION_ARCHIVE_DIGEST_MISMATCH", secret: "EXTENSION_CONFIG_DECRYPT_FAILED",
    first: "EXTENSION_GROUP_CONFLICT", second: "EXTENSION_GROUP_CONFLICT", "other-brand": "EXTENSION_BRAND_ACTIVE",
    broken: "EXTENSION_ACTIVATION_FAILED",
  } });
});

function missingProvider() {
  const service = { contract: "docs.read", methods: { read: { output: z.strictObject({}) } } };
  const bytes = pack({ key: "reader", version: "1.0.0", name: "阅读", services: { consumes: { docs: service } },
    contributes: { operations: [{ key: "read", services: ["docs"], method: "GET", ...service.methods.read }] },
  }, `export function activate(){return {handlers:{read:()=>({})}}}`);
  const client = inspect(bytes);
  const docs = inspect(pack({ key: "docs", version: "1.0.0", name: "文档", services: { provides: { docs: service } },
    contributes: {} }, `export function activate(){return {services:{docs:{read:()=>({})}}}}`));
  const nodes = [client, docs].map(({ manifest, contracts }) => ({ id: crypto.randomUUID(), key: manifest.key,
    services: manifest.services, signatures: contracts.services }));
  const rows = nodes.map(({ id, key }, i): Row => ({ id, key, desired: i ? "1".repeat(64) : client.digest,
    generation: null, running: null, failure: null, revision: 1, configRevision: 0, sealed: null, uninstalled: false,
    cleanupDigests: [], runtimeCleanup: null }));
  const objects = new Map([[`console-extensions/${client.digest}.zip`, bytes]]);
  const host = createRuntime({ ...deps, objectStore: archives(objects) });
  host.repo.all = (() => Promise.resolve(rows)) as unknown as typeof host.repo.all;

  return { host, nodes, rows, objects };
}

test.serial("提供方缺失归档时仍启动调用方，也不向未提交的清理记录写回执", async () => {
  const { host, rows } = missingProvider();
  const launch = spyOn(ExtensionWorker.prototype, "start");
  const record = spyOn(host.repo, "recordCleanup");
  host.repo.publish = async (_, active, failures) => {
    expect(active.map(item => item.id)).toEqual([rows[0].id]);
    expect(failures.has(rows[0].id)).toBe(false);
    expect(failures.get(rows[1].id)?.code).toBe("EXTENSION_ARCHIVE_MISSING");
  };
  try {
    await host.start();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  } finally { record.mockRestore(); launch.mockRestore(); await host.close(); }
});

test.serial("已握手且可发布的实例在发布失败时释放未完成，再次关闭只重试未完成的写入", async () => {
  const { host, rows } = missingProvider();

  const [reader] = rows;
  rows.pop();

  const error = Error("publication aborted");
  host.repo.publish = async (_, active) => {
    expect(active.map(item => item.id)).toEqual([reader.id]);
    throw error;
  };
  const drain = spyOn(ExtensionWorker.prototype, "drainWrites").mockRejectedValueOnce(Error("pending"));
  const exit = spyOn(ExtensionWorker.prototype, "close");
  try {
    await expect(host.start()).rejects.toBe(error);
    await host.close();
    expect(drain).toHaveBeenCalledTimes(2);
    expect(exit).toHaveBeenCalledTimes(1);
  } finally { exit.mockRestore(); drain.mockRestore(); await host.close(); }
});

for (const phase of ["握手后", "发布事务中"]) test.serial(`${phase}进程退出时，不发布失联代次或启动旧包`, async () => {
  const { host, rows, objects } = missingProvider();
  const row = rows[0];
  rows.pop();

  function store(version: string, body: string) {
    const bytes = pack({ key: row.key, version, name: "阅读",
      contributes: { operations: [{ key: "read", services: ["docs"], method: "GET", output: z.strictObject({}) }] },
      services: { consumes: { docs: { contract: "docs.read", methods: { read: { output: z.strictObject({}) } } } } },
    }, `export function activate(){return {handlers:{read(){${body}}}}}`);
    const { digest } = inspect(bytes);
    objects.set(`console-extensions/${digest}.zip`, bytes);
    return digest;
  }
  row.desired = store("2.0.0", "process.exit(7)");
  row.running = store("1.0.0", "return {}");
  let exitTarget: (() => Promise<void>) | undefined;
  const exit = async (worker: ExtensionWorker) => {
    await expect(worker.channel.request({ kind: "operation", key: "read", input: {}, actor: { userId: actor.userId },
      requestId: crypto.randomUUID(), stream: false }, AbortSignal.timeout(2000))).rejects.toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
  };
  const start = ExtensionWorker.prototype.start;
  const launch = spyOn(ExtensionWorker.prototype, "start").mockImplementation(async function (this: ExtensionWorker) {
    await start.call(this);
    if (exitTarget) return;
    exitTarget = () => exit(this);
    if (phase === "握手后") await exitTarget();
  });
  const committed: string[] = [];
  const attempted: string[] = [];
  host.repo.publish = async (_, active, failures, _blocked, binding) => {
    attempted.push(...active.map(item => item.digest));
    if (active[0]?.digest === row.desired && phase === "发布事务中") await exitTarget!();
    binding!.assertReady();
    expect(failures.get(row.id)?.code).toBe("EXTENSION_ACTIVATION_FAILED");
    committed.push(...active.map(item => item.digest));
  };
  try {
    await host.start();
    expect(attempted).toEqual(phase === "握手后" ? [] : [row.desired!]);
    expect(committed).toEqual([]);
    expect(launch).toHaveBeenCalledTimes(1);
  } finally { launch.mockRestore(); await host.close(); }
});

test.serial("提供方无法握手时仍独立发布上游", async () => {
  const { host, rows, objects } = missingProvider();
  const [reader, store] = rows;
  const docs = { contract: "docs.read", methods: { read: { output: z.strictObject({}) } } };
  const install = (version: string) => {
    const bytes = pack({ key: store.key, version, name: "文档", contributes: {},
      services: { provides: { docs } } }, `export function activate(){throw Error('unavailable')}`);
    const { digest } = inspect(bytes);
    objects.set(`console-extensions/${digest}.zip`, bytes);
    return digest;
  };
  store.desired = install("2.0.0");
  store.running = install("1.0.0");
  host.repo.publish = async (_, active, failures, blocked) => {
    expect(active.map(item => item.id)).toEqual([reader.id]);
    expect(failures.get(store.id)?.code).toBe("EXTENSION_ACTIVATION_FAILED");
    expect(failures.has(reader.id)).toBe(false);
    expect(blocked.size).toBe(0);
  };
  const start = spyOn(ExtensionWorker.prototype, "start");
  try {
    await host.start();
    expect(start).toHaveBeenCalledTimes(2);
  } finally { start.mockRestore(); await host.close(); }
});

test("停用回执和首次对账都断线时，恢复连接后只清理一次，不重放停用", async () => {
  const bytes = pack({ key: "offline", name: "离线", version: "1.0.0", contributes: { directory: true } });
  const row = { id: crypto.randomUUID(), key: "offline", desired: inspect(bytes).digest, revision: 1,
    configRevision: 0, sealed: null, runtimeCleanup: null } as Row;
  const host = createRuntime({ ...deps, objectStore: archives(new Map([[`console-extensions/${row.desired}.zip`, bytes]])) });
  host.repo.all = (() => Promise.resolve([row])) as unknown as typeof host.repo.all;

  host.repo.publish = async (_, active) => { expect(active.map(item => item.id)).toEqual([row.id]); };
  let attempts = 0, reads = 0;
  const cleaned = Promise.withResolvers<void>();
  host.repo.select = async () => { attempts++; throw Error("offline"); };
  host.repo.deactivation = async () => {
    if (++reads === 1) throw Error("offline");
    return { revision: 2, desired: null, generation: null, runtimeCleanup: { retries: 0 } };
  };
  host.repo.recordCleanup = async (id, revision, state) => {
    expect([id, revision, state]).toEqual([row.id, 2, null]);
    cleaned.resolve();
  };
  try {
    await host.start();
    await expect(host.disable(row, 1, "admin")).rejects.toThrow("offline");
    await cleaned.promise;
    expect([attempts, reads]).toEqual([1, 2]);
  } finally { await host.close(); }
});

test("派发前账号、权限、成员代次或安装变化，普通和流式操作都不能进入 Worker", async () => {
  const source = `export function activate(){let count=0; return {handlers:{run(){count++;return {}},
    async *watch(){count++;yield {}},count(){return {count}}}}}`;
  const operation = { method: "POST" as const, models: true as const, access: "organizationAdmin" as const, output: z.strictObject({}) };
  const { manifest, contracts } = inspect(pack({ name: "Test", key: "extension", version: "1.0.0",
    contributes: { operations: [
      { ...operation, key: "run" }, { ...operation, key: "watch", stream: true },
      { key: "count", method: "GET", access: "authenticated", output: z.strictObject({ count: z.number() }) },
    ] } }, source));
  const host = createRuntime(deps);
  const row = { id: crypto.randomUUID(), desired: "active", generation: "current" } as Row;
  const member = { organizationId: "team", id: "member", generation: "one", permissions: { "organizationExtension.manage": "organization" as const } };
  const original = { ...actor, member };
  const worker = new ExtensionWorker({ installationId: row.id, handlers: ["run", "watch", "count"], resources: [], schedules: [], source },
    "fixture@1", async () => false);
  const signal = new AbortController().signal;
  try {
    await worker.start();
    for (const key of ["run", "watch"]) for (const change of ["account", "permission", "generation", "installation"]) {

      host.repo.active = async () => change !== "installation";
      const principal = async () => change === "account" ? { ...original, userId: "other" }
        : change === "permission" ? { ...actor, member: { ...member, permissions: {} } }
        : change === "generation" ? { ...actor, member: { ...member, generation: "two" } } : original;
      await expect(invoke(host.repo, deps, row, manifest, contracts, worker, original, new Request(origin, { method: "POST" }),
        manifest.operations.find(op => op.key === key), {}, () => {}, principal, key === "watch" ? () => {} : undefined, signal)).rejects.toMatchObject({ code: change === "installation" ? "EXTENSION_DISABLED" : "PERMISSION_DENIED" });

    }
    for (const key of ["run", "watch"]) for (const step of ["principal", "active"]) {
      const controller = new AbortController();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      async function pause(at: string) {
        if (step !== at) return;
        entered.resolve();
        await release.promise;
      }
      host.repo.active = async () => { await pause("active"); return true; };
      const request = new Request(origin, { method: "POST", signal: controller.signal });
      const result = invoke(host.repo, deps, row, manifest, contracts, worker, original, request, manifest.operations.find(op => op.key === key), {}, () => {},
        async () => { await pause("principal"); return original; }, key === "watch" ? () => {} : undefined, signal);

      await entered.promise;
      controller.abort();
      try { await expect(result).rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" }); }
      finally { release.resolve(); }
    }
    host.repo.active = async () => true;
    expect(await invoke(host.repo, deps, row, manifest, contracts, worker, actor, new Request(origin), manifest.operations[2], {}, () => {},
      async () => actor, undefined, signal)).toEqual({ count: 0 });
  } finally {
    await worker.close();
    await host.close();
  }
});

test("第三方异常不能伪造身份响应，配置能力的宿主错误仍返回原状态和原因", async () => {
  const bytes = pack({ name: "Test", key: "extension", version: "1.0.0", contributes: {
    operations: [{ key: "read", method: "GET", access: "authenticated", output: z.strictObject({}) }],
  } }, "export function activate(){}");
  const { manifest, contracts } = inspect(bytes);
  const host = createRuntime(deps);
  const request = new Request(origin);
  const row = { id: crypto.randomUUID(), desired: "active", configRevision: 0 } as Row;
  host.repo.active = async () => true;
  const call = async (body: string) => {
    const worker = new ExtensionWorker({
      installationId: row.id, handlers: ["read"], resources: [], schedules: [],
      source: `export function activate(){return {handlers:{async read({config}) { ${body} }}}}`,
    }, "fixture@1", async () => false);
    try {
      await worker.start();
      return await invoke(host.repo, deps, row, manifest, contracts, worker, actor, request, manifest.operations[0], {}, () => {},
        async () => actor, undefined, new AbortController().signal);
    } finally {
      await worker.close();
    }
  };
  try {
    await expect(call('throw Object.assign(Error("private-provider"), { status: 401, code: "ACCOUNT_CHANGED" });'))
      .rejects.toMatchObject({ status: 502, code: "EXTENSION_CALL_FAILED", message: "扩展执行失败" });
    await expect(call("return config.read();")).rejects.toMatchObject({ status: 403, code: "EXTENSION_CONFIG_ACCESS_DENIED" });
    await expect(call('return { unexpected: "private-output" };')).rejects.toMatchObject({ status: 502, code: "EXTENSION_CONTRACT_INVALID" });
  } finally {
    await host.close();
  }
});

test("流式操作满载在 SSE 前返回限流错误，释放重启计数和未发送的调用槽", async () => {
  const source = "export function activate(){return {handlers:{async *read(){yield {}}}}}";
  const { manifest, contracts } = inspect(pack({ name: "Test", key: "extension", version: "1.0.0", contributes: {
    operations: [{ key: "read", method: "POST", stream: true, access: "authenticated", output: z.strictObject({}) }],
  } }, source));
  const host = createRuntime(deps);
  const row = { id: crypto.randomUUID(), desired: "active" } as Row;
  const worker = new ExtensionWorker({
    installationId: row.id, handlers: ["read"], resources: [], schedules: [], source,
  }, "fixture@1", async () => false);
  const held = new AbortController();
  let writers = 0;
  const call = () => invoke(host.repo, deps, row, manifest, contracts, worker, actor, new Request(origin, { method: "POST" }),
    manifest.operations[0], {}, () => {}, async () => actor, signal => {
      writers++;
      signal.addEventListener("abort", () => writers--, { once: true });
    }, new AbortController().signal);
  try {
    await worker.start();
    for (const [method, stream] of [["GET", true], ["POST", false]] as const) {
      await expect(invoke(host.repo, deps, row, manifest, contracts, worker, actor, new Request(origin, { method }),
        manifest.operations[0], {}, () => {}, async () => actor, stream ? () => {} : undefined, held.signal))
        .rejects.toMatchObject({ status: 404, code: "EXTENSION_OPERATION_NOT_FOUND" });
    }
    for (let i = 0; i < 32; i++) worker.channel.stream({
      kind: "operation", key: "read", requestId: crypto.randomUUID(), input: {}, actor: { userId: actor.userId }, stream: true,
    }, held.signal, () => ({
      authorize: async () => {}, config: { read: async () => ({ revision: 0, values: {}, configured: [] }) },
      secrets: { get: async () => undefined },
    }));
    await expect(call()).rejects.toMatchObject({ status: 429, code: "EXTENSION_CALL_LIMIT" });
    expect(writers).toBe(0);
    held.abort();
    const response = await call() as Response;
    expect(await response.text()).toContain("event: done");
    expect(writers).toBe(0);
  } finally {
    held.abort();
    await worker.close();
    await host.close();
  }
});

test("回读核对写入结果，既有对象只在缺失或损坏时修复，存储故障不覆盖", async () => {
  const bytes = pack({ name: "Sample", key: "fixture", version: "1.0.0", contributes: { directory: true } });
  const { digest } = inspect(bytes);
  let writes = 0;
  let state: "missing" | "unavailable" | "corrupt" | "ok" = "missing";
  const store = {
    async read() {
      if (state === "missing" || state === "unavailable") throw new ObjectStoreError(state, "private");
      const data = state === "ok" ? bytes : bytes.slice(1);
      return { body: new Response(Buffer.from(data)).body!, metadata: { size: bytes.length, contentType: "application/zip" } };
    },
    async put() { writes++; state = "ok"; },
  } as unknown as Dependencies["objectStore"];
  const verify = () => verifyOrRepairArchive(store, bytes, digest);
  await verify();
  await verify();
  expect(writes).toBe(1);
  state = "corrupt";
  await verify();
  expect(writes).toBe(2);
  state = "unavailable";
  await expect(verify()).rejects.toMatchObject({ code: "EXTENSION_ARCHIVE_VERIFICATION_FAILED" });
  expect(writes).toBe(2);
  state = "corrupt";
  const bad = { ...store!, put: async () => ({ size: bytes.length, contentType: "application/zip" }) };
  await expect(saveArchive(bad, bytes, digest)).rejects.toMatchObject({ code: "EXTENSION_ARCHIVE_DIGEST_MISMATCH" });
  await expect(verifyOrRepairArchive(bad, bytes, digest)).rejects.toMatchObject({ code: "EXTENSION_ARCHIVE_REPAIR_FAILED" });
});

test("已移除的 PUT 配置诊断仍可在历史加载记录中展示", () => {
  const code = "EXTENSION_SDK_PUT_ACCESS";
  expect(publicLoadFailure({ code })).toEqual({ code });
});
