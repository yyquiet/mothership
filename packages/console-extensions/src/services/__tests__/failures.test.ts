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
import { management } from "../management";
import { emptyPolicy, recoverBindings, resolveServices, type ServiceNode } from "../service-plan";
import { planRecovery } from "../recovery";
import { inspect } from "../archive";
import { configuration } from "../../configuration";
import { invoke } from "../operations";

const noServices = async () => ({ policy: emptyPolicy(), revision: 0, nodes: [] });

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
    const old = Buffer.from(pack({ name: "Sample", key: "fixture", host: "^2", version: "1.0.0", contributes: {
      operations: [{ key: "read", method: "GET", output: z.strictObject({}) }],
    } }, "export function activate(){}"));
    const marker = old.indexOf('"worker"');
    expect(marker).toBeGreaterThan(0);
    old.write('"legacy"', marker);
    const rejected = await upload(origin, new File([old], "fixture.zip"));
    expect(rejected).toMatchObject({ status: 422, code: "EXTENSION_SDK_WORKER_INCOMPATIBLE" });
    const stored = activationFailure(inspectError(old), "EXTENSION_ARCHIVE_READ_FAILED");
    expect(publicLoadFailure(stored)).toEqual({ code: "EXTENSION_SDK_WORKER_INCOMPATIBLE" });
    // SDK ZIPs store uncompressed entries. Exercise manifest checks before the canonical byte comparison.
    for (const [original, replacement, code, expectedParams] of [
      ["^2", "^3", "EXTENSION_SDK_VERSION_INCOMPATIBLE", { declared: "^3", current: "2.0.0" }],
      ["fixture", "INVALID", "EXTENSION_CONTRACT_INVALID", { location: "manifest.json" }],
    ] as const) {
      const bytes = Buffer.from(pack({ name: "Sample", key: "fixture", host: "^2", version: "1.0.0", contributes: { directory: true } }));
      const offset = bytes.indexOf(JSON.stringify(original));
      expect(offset).toBeGreaterThan(0);
      bytes.write(JSON.stringify(replacement), offset);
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

test("启动按宿主阶段归类，加载失败不会发布代次，正常包仍可激活", async () => {
  const objects = new Map<string, Uint8Array>();
  const rows: Row[] = [];
  function add(key: string, options: Record<string, unknown> = {}, server?: string) {
    const bytes = pack({ key, name: key, host: "^2", version: "1.0.0", contributes: { directory: true, ...options } }, server);
    const { digest } = inspect(bytes);
    objects.set("console-extensions/" + digest + ".zip", bytes);
    const row: Row = { key, id: key, desired: digest, generation: null, running: null, lastGood: null, failure: null,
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
    runtime.repo.bindings.snapshot = noServices;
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

test("管理摘要和重启确认使用待生效提供方所在的修订", async () => {
  const host = createRuntime(deps);
  host.repo.list = async () => [{ id: "client", key: "client", failure: { code: "EXTENSION_SERVICE_REQUIRED" }, history: [],
    revision: 1, configRevision: 0, desired: "client", running: null, bindings: 0, cleanupPending: false, uninstalled: false }];
  host.repo.bindings.state = async () => ({ id: "state", policy: emptyPolicy(), revision: 1 });
  let revision = 2;
  const manage = management(deps, host.repo, () => undefined, () => undefined, () => ({ revision: 0, failures: [],
    pendingProviders: async () => ({ revision, providers: new Map([["client", revision === 2 ? "alpha" : "beta"]]) }),
  }));
  try {
    const first = await manage.summary(actor);
    expect(first.serviceRevision).toBe(2);
    expect(first.items[0].pendingProvider).toBe("alpha");
    revision++;
    const second = await manage.summary(actor);
    expect(second.serviceRevision).toBe(3);
    expect(second.items[0].pendingProvider).toBe("beta");
    expect(second.restart.snapshot).not.toBe(first.restart.snapshot);
  } finally { await host.close(); }
});

function missingProvider() {
  const service = { contract: "docs.read", version: "1.0.0", methods: { read: { output: z.strictObject({}) } } };
  const bytes = pack({ key: "reader", version: "1.0.0", host: "^2", name: "阅读", services: { consumes: { docs: service } },
    contributes: { operations: [{ key: "read", method: "GET", ...service.methods.read }] },
  }, `export function activate(){return {handlers:{read:()=>({})}}}`);
  const client = inspect(bytes);
  const docs = inspect(pack({ key: "docs", version: "1.0.0", host: "^2", name: "文档", services: { provides: { docs: service } },
    contributes: {} }, `export function activate(){return {services:{docs:{read:()=>({})}}}}`));
  const nodes = [client, docs].map(({ manifest, contracts }) => ({ id: crypto.randomUUID(), key: manifest.key,
    services: manifest.services, signatures: contracts.services }));
  const rows = nodes.map(({ id, key }, i): Row => ({ id, key, desired: i ? "1".repeat(64) : client.digest,
    generation: null, running: null, lastGood: null, failure: null, revision: 1, configRevision: 0, sealed: null, uninstalled: false,
    cleanupDigests: [], runtimeCleanup: null }));
  const objects = new Map([[`console-extensions/${client.digest}.zip`, bytes]]);
  const host = createRuntime({ ...deps, objectStore: archives(objects) });
  host.repo.all = (() => Promise.resolve(rows)) as unknown as typeof host.repo.all;
  host.repo.bindings.snapshot = async () => ({ ...await noServices(), nodes });
  return { host, nodes, rows, objects };
}

test.serial("发布回滚时仍回收暂存实例，不向未提交的清理记录写回执", async () => {
  const { host } = missingProvider();
  const error = Error("publication aborted");
  let recovered = false;
  const drain = spyOn(ExtensionWorker.prototype, "drainWrites").mockRejectedValueOnce(Error("pending"))
    .mockImplementationOnce(async () => { recovered = true; });
  const record = spyOn(host.repo, "recordCleanup");
  host.repo.publish = async () => { throw error; };
  try {
    await expect(host.start()).rejects.toBe(error);
    expect(recovered).toBe(true);
    expect(record).not.toHaveBeenCalled();
    await host.close();
    expect(drain).toHaveBeenCalledTimes(2);
  } finally { record.mockRestore(); drain.mockRestore(); await host.close(); }
});

test.serial("已握手且可发布的实例在发布失败时释放未完成，再次关闭只重试未完成的写入", async () => {
  const { host, rows } = missingProvider();
  // 将必选服务换成同一签名的内置实现，确保调用方进入发布集合，而非提前被依赖检查撤销。
  const snapshot = await host.repo.bindings.snapshot();
  const [reader, docs] = snapshot.nodes;
  rows.pop();
  host.repo.bindings.snapshot = async () => ({ ...snapshot, nodes: [reader, { ...docs, id: "builtin:docs" }] });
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

test.serial("必选提供方缺失归档时，回退须等暂存调用方释放，失败保留原句柄供重试", async () => {
  const { host, rows, nodes, objects } = missingProvider();
  const old = pack({ key: "reader", version: "0.9.0", host: "^2", name: "阅读",
    contributes: { operations: [{ key: "read", method: "GET", output: z.strictObject({}) }] },
  }, `export function activate(){return {handlers:{read:()=>({})}}}`);
  const { digest } = inspect(old);
  objects.set(`console-extensions/${digest}.zip`, old);
  Object.assign(rows[0], { generation: crypto.randomUUID(), running: digest, lastGood: digest });
  const checked = spyOn(host.repo, "checkRollback").mockResolvedValue(undefined);
  const recorded = Promise.withResolvers<string | undefined>();
  host.repo.recordCleanup = async (_id, _revision, state) => { recorded.resolve(state?.failure); };
  host.repo.publish = async (_, active, failures, blocked) => {
    expect(checked).toHaveBeenCalledTimes(1);
    expect(active).toEqual([]);
    expect(failures.get(nodes[0].id)?.code).toBe("EXTENSION_SERVICE_REQUIRED");
    expect(blocked.has(nodes[0].id)).toBe(true);
  };
  // 进程已经退出但写入收尾仍失败，仅依靠锁检查会误报清理完成。
  const drain = spyOn(ExtensionWorker.prototype, "drainWrites").mockRejectedValueOnce(Error("pending")).mockRejectedValueOnce(Error("pending"));
  try {
    await host.start();
    expect(await recorded.promise).toBe("storage");
    // 回执写入尚未返回时，重试会复用本轮清理；等它结束后才重新释放失败的句柄。
    expect(await host.retryCleanup(nodes[0].id, 1, actor.userId)).toMatchObject({ pending: true, code: "EXTENSION_CLEANUP_WRITE_PENDING" });
    expect(await host.retryCleanup(nodes[0].id, 1, actor.userId)).toMatchObject({ pending: false });
  } finally { checked.mockRestore(); drain.mockRestore(); await host.close(); }
});

for (const phase of ["握手后", "发布事务中"]) test.serial(`${phase}进程退出时，不发布失联代次，同次启动回退到旧包`, async () => {
  const { host, rows, objects } = missingProvider();
  const row = rows[0];
  rows.pop();
  const snapshot = await host.repo.bindings.snapshot();
  host.repo.bindings.snapshot = async () => ({ ...snapshot, nodes: [snapshot.nodes[0], { ...snapshot.nodes[1], id: "builtin:docs" }] });
  function store(version: string, body: string) {
    const bytes = pack({ key: row.key, version, host: "^2", name: "阅读",
      contributes: { operations: [{ key: "read", method: "GET", output: z.strictObject({}) }] },
      services: { consumes: { docs: { contract: "docs.read", version: "1.0.0", methods: { read: { output: z.strictObject({}) } } } } },
    }, `export function activate(){return {handlers:{read(){${body}}}}}`);
    const { digest } = inspect(bytes);
    objects.set(`console-extensions/${digest}.zip`, bytes);
    return digest;
  }
  row.desired = store("2.0.0", "process.exit(7)");
  row.lastGood = store("1.0.0", "return {}");
  host.repo.checkRollback = async (row, candidate) => { configuration(deps.secret, row, candidate.manifest); };
  let target: ExtensionWorker | undefined;
  const exit = async (worker: ExtensionWorker) => {
    await expect(worker.channel.request({ kind: "operation", key: "read", input: {}, actor: { userId: actor.userId },
      requestId: crypto.randomUUID(), stream: false }, AbortSignal.timeout(2000))).rejects.toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
  };
  const start = ExtensionWorker.prototype.start;
  const launch = spyOn(ExtensionWorker.prototype, "start").mockImplementation(async function (this: ExtensionWorker) {
    await start.call(this);
    if (target) return;
    target = this;
    if (phase === "握手后") await exit(this);
  });
  const committed: string[] = [];
  const attempted: string[] = [];
  host.repo.publish = async (_, active, failures, _blocked, binding) => {
    attempted.push(...active.map(item => item.digest));
    if (active[0]?.digest === row.desired && phase === "发布事务中") await exit(target!);
    binding!.assertReady();
    expect(failures.get(row.id)?.code).toBe("EXTENSION_ACTIVATION_FAILED");
    committed.push(...active.map(item => item.digest));
  };
  try {
    await host.start();
    expect(attempted).toEqual(phase === "握手后" ? [row.lastGood!] : [row.desired!, row.lastGood!]);
    expect(committed).toEqual([row.lastGood!]);
    expect(launch).toHaveBeenCalledTimes(2);
  } finally { launch.mockRestore(); await host.close(); }
});

test.serial("旧实现也无法握手时，撤销依赖该实现的暂存调用方，不发布虚假绑定", async () => {
  const { host, rows, objects } = missingProvider();
  const [reader, store] = rows;
  const docs = { contract: "docs.read", version: "1.0.0", methods: { read: { output: z.strictObject({}) } } };
  const install = (version: string) => {
    const bytes = pack({ key: store.key, version, name: "文档", host: "^2", contributes: {},
      services: { provides: { docs } } }, `export function activate(){throw Error('unavailable')}`);
    const { digest } = inspect(bytes);
    objects.set(`console-extensions/${digest}.zip`, bytes);
    return digest;
  };
  store.desired = install("2.0.0");
  store.lastGood = install("1.0.0");
  host.repo.checkRollback = async (row, candidate) => { configuration(deps.secret, row, candidate.manifest); };
  host.repo.publish = async (_, active, failures, blocked, binding) => {
    expect(active).toEqual([]);
    expect(failures.get(store.id)?.code).toBe("EXTENSION_ACTIVATION_FAILED");
    expect(failures.get(reader.id)?.code).toBe("EXTENSION_SERVICE_REQUIRED");
    expect(blocked.size).toBe(0);
    expect(binding?.policy.applied).toEqual({});
  };
  const start = spyOn(ExtensionWorker.prototype, "start");
  try {
    await host.start();
    expect(start).toHaveBeenCalledTimes(3);
  } finally { start.mockRestore(); await host.close(); }
});

test("超过穷举上限的共享分组整批恢复，不牺牲其他组的健康目标", () => {
  const nodes: ServiceNode[] = [];
  const targets = new Map<string, ReturnType<typeof inspect>>();
  const previous = new Map<string, ReturnType<typeof inspect>>();
  const unavailable = new Set<string>();
  const policy = emptyPolicy();
  function add(key: string, group: string, failed: boolean) {
    const build = (version: string) => inspect(pack({ key, version, name: key, host: "^2",
      contributes: { groups: [{ key: group, title: version }] }, services: { provides: { docs: {
        contract: key + ".docs", version, methods: { read: { output: z.strictObject({}) } },
      } } } }, `export function activate(){return {services:{docs:{read:()=>({})}}}}`));
    const current = build("2.0.0");
    targets.set(key, current);
    nodes.push({ id: key, key, services: current.manifest.services, signatures: current.contracts.services });
    if (failed) {
      unavailable.add(key);
      previous.set(key, build("1.0.0"));
    }
  }
  for (let i = 0; i < 24; i++) add("store" + i, "common", true);
  add("healthy", "private", false);
  add("conflict", "private", true);
  const baseline = recoverBindings(nodes, policy, resolveServices(nodes, policy), unavailable, new Map());
  const { plan, selected } = planRecovery(nodes, policy, targets, previous, unavailable, baseline, new Set());
  expect(plan.blocked).toEqual(new Set(["conflict"]));
  expect(selected).toEqual(new Set([...unavailable].filter(id => id !== "conflict")));
});

test("服务升级启动超时或新配置不兼容时，只发布校验通过的旧版并保留失败原因", async () => {
  const objects = new Map<string, Uint8Array>();
  const rows: Row[] = [];
  const nodes: ServiceNode[] = [];
  for (const key of ["slow", "config"]) {
    function archive(version: string, max: number, timeout = false) {
      const bytes = pack({ key, version, name: key, host: "^2", contributes: {}, config: { limit: { type: "number", title: "限制", max } },
        services: { provides: { docs: { contract: key + ".docs", version, methods: { get: { output: z.strictObject({}) } } } } } },
        timeout ? "export async function activate(){await new Promise(()=>{})}" : "export function activate(){return {services:{docs:{get(){return {}}}}}}" );
      const archive = inspect(bytes);
      objects.set(`console-extensions/${archive.digest}.zip`, bytes);
      return archive;
    }
    const previous = archive("1.0.0", 10);
    const target = archive("1.1.0", key === "config" ? 1 : 10, key === "slow");
    const row: Row = { key, id: crypto.randomUUID(), desired: target.digest, running: previous.digest, lastGood: previous.digest, generation: crypto.randomUUID(),
      failure: null, revision: 2, configRevision: 1, sealed: null, uninstalled: false, cleanupDigests: [], runtimeCleanup: null };
    row.sealed = configuration(deps.secret, row, previous.manifest).seal({ limit: 5 });
    rows.push(row);
    nodes.push({ id: row.id, key, services: target.manifest.services, signatures: target.contracts.services });
  }
  const runtime = createRuntime({ ...deps, objectStore: archives(objects) });
  runtime.repo.all = (() => Promise.resolve(rows)) as unknown as typeof runtime.repo.all;
  runtime.repo.bindings.snapshot = async () => ({ ...await noServices(), nodes });
  runtime.repo.checkRollback = async (row, candidate) => { configuration(deps.secret, row, candidate.manifest); };
  runtime.repo.publish = async (_, active, failures) => {
    expect(active.map(a => a.digest)).toEqual(rows.map(row => row.running!));
    expect(failures.get(rows[0].id)?.code).toBe("EXTENSION_ACTIVATION_TIMEOUT");
    expect(failures.get(rows[1].id)?.code).toBe("EXTENSION_CONFIG_TYPE_CHANGED");
  };
  try { await runtime.start(); } finally { await runtime.close(); }
}, 16000);
test("停用回执和首次对账都断线时，恢复连接后只清理一次，不重放停用", async () => {
  const bytes = pack({ key: "offline", name: "离线", host: "^2", version: "1.0.0", contributes: { directory: true } });
  const row = { id: crypto.randomUUID(), key: "offline", desired: inspect(bytes).digest, revision: 1,
    configRevision: 0, sealed: null, runtimeCleanup: null } as Row;
  const host = createRuntime({ ...deps, objectStore: archives(new Map([[`console-extensions/${row.desired}.zip`, bytes]])) });
  host.repo.all = (() => Promise.resolve([row])) as unknown as typeof host.repo.all;
  host.repo.bindings.snapshot = noServices;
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

test("第三方异常不能伪造身份响应，配置能力的宿主错误仍返回原状态和原因", async () => {
  const bytes = pack({ name: "Test", key: "extension", host: "^2", version: "1.0.0", contributes: {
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
      return await invoke(host.repo, deps, row, manifest, contracts, worker, actor, request, "read", {}, () => {},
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
  const { manifest, contracts } = inspect(pack({ name: "Test", key: "extension", host: "^2", version: "1.0.0", contributes: {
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
    "read", {}, () => {}, async () => actor, signal => {
      writers++;
      signal.addEventListener("abort", () => writers--, { once: true });
    }, new AbortController().signal);
  try {
    await worker.start();
    for (let i = 0; i < 32; i++) worker.channel.stream({
      kind: "operation", key: "read", requestId: crypto.randomUUID(), input: {}, actor: { userId: actor.userId }, stream: true,
    }, held.signal, () => ({
      authorize: async () => {}, config: { read: async () => ({ revision: 0, values: {}, pending: [], configured: [] }) },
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
