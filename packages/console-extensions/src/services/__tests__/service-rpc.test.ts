import { expect, test } from "bun:test";
import { compileServices, pack, z, type Extension } from "@mothership/console-sdk";
import { resolveServices, validateChange, type ServiceNode } from "../service-plan";
import { entryCheck } from "../runtime";
import { exposeServices, serviceAvailability, serviceRouter } from "../service-rpc";
import { ExtensionWorker } from "../worker/supervisor";

const method = { input: z.strictObject({ id: z.string() }), output: z.strictObject({ value: z.string() }) };
const contract = { contract: "docs.lookup", methods: { get: method } };
const provide = { ...contract, access: "authenticated" as const };
const consume = { ...contract };
function node(id: string, declaration: NonNullable<Extension["services"]>): ServiceNode {
  return { id, key: id, ...compileServices(declaration) };
}
const source = node("report", { consumes: { lookup: consume } });
const provider = node("store", { provides: { search: provide } });

/** 通过宿主的真实 Worker 健康检查，不把缺席的调用方当作在线。 */
async function runningReport() {
  const worker = new ExtensionWorker({ installationId: source.id, handlers: ["lookup"], services: {}, schedules: [], resources: [],
    source: `export function activate(){return {handlers:{lookup:({services,input})=>services.lookup.get(input)}}}` },
    "report@1", async () => true);
  await worker.start();
  return { live: new Map([[source.id, { generation: "report-v1", scope: new AbortController(), worker }]]),
    [Symbol.asyncDispose]: () => worker.close() };
}

test("服务标识唯一，拒绝自调用、替代实现、版本协商和保留命名空间", () => {
  expect(() => resolveServices([provider, node("other", { provides: { lookup: provide } })])).toThrow();
  expect(() => node("docs", { provides: { lookup: provide }, consumes: { remote: consume } })).toThrow();
  expect(() => resolveServices([node("org", { provides: { docs: { ...provide, contract: "mothership.docs" } } })])).toThrow();
  for (const extra of [{ version: "1.0.0" }, { implements: true }]) {
    expect(() => compileServices({ provides: { lookup: { ...provide, ...extra } } })).toThrow();
  }
  expect(() => pack({ key: "other", name: "文档", version: "1.0.0", contributes: {},
    services: { provides: { lookup: provide } } }, "export function activate(){}")).toThrow();
  expect(resolveServices([source, provider]).links[0].provider).toBe(provider.id);
});

test("独立声明的嵌套对象和枚举顺序不影响兼容性，必填、枚举与数量约束仍需一致", () => {
  const output = z.strictObject({ items: z.array(z.strictObject({ id: z.string(), state: z.enum(["ok", "new"]) }).nullable()).max(5) });
  const reader = node("reader", { consumes: { docs: { ...consume, methods: { get: { output } } } } });
  const resolve = (id: z.ZodType, state = z.enum(["new", "ok"] as string[]), limit = 5) => {
    const output = z.strictObject({ items: z.array(z.strictObject({ state, id }).nullable()).max(limit) });
    const store = node("store", { provides: { docs: { ...provide, methods: { get: { output } } } } });
    return resolveServices([reader, store]).links[0];
  };
  expect(resolve(z.string()).provider).toBe("store");
  for (const link of [resolve(z.string().optional()), resolve(z.string(), z.enum(["new", "bad"] as string[])), resolve(z.string(), undefined, 6)])
    expect(link.diagnostic?.params?.reason).toBe("OUTPUT");
});

test("可选回边不参与启动排序，但运行时禁止跨服务递归", async () => {
  const left = { ...contract, access: "authenticated" as const, contract: "left.read" };
  const right = { ...left, contract: "right.read" };
  const a = exposeServices("left", { provides: { read: left }, consumes: { other: right } },
    { read: { get: ({ services, input }) => services.other.get(input) } }, () => true);
  const b = exposeServices("right", { provides: { read: right }, consumes: { other: { ...left, optional: true } } },
    { read: { get: ({ services, input }) => services.other!.get(input) } }, () => true);
  const plan = resolveServices([a, b]);
  expect(plan.cycles).toEqual([]);
  expect(plan.order).toEqual([b.id, a.id]);
  const router = serviceRouter(plan, new Map(), [a, b], async () => true, identity);
  try {
    const api = await router.clients(a, new Request("http://localhost"));
    await expect(api.other.get({ id: "doc" })).rejects.toMatchObject({ code: "EXTENSION_SERVICE_CYCLE" });
  } finally { router.close(); }
});

test("可选缺失不阻止启动；必选环展示完整链，传递阻止必选消费者", () => {
  const a = node("a", { provides: { a: provide }, consumes: { other: { ...consume, contract: "other.search", optional: true } } });
  const b = node("b", { provides: { b: { ...provide, contract: "other.search" } }, consumes: { docs: consume } });
  const active = resolveServices([a, source]);
  expect(active.blocked.size).toBe(0);
  const required = node("a", { provides: { a: provide }, consumes: { other: { ...consume, contract: "other.search" } } });
  const cycle = resolveServices([required, b, source]);
  expect(cycle.blocked.has("report")).toBe(true);
  expect(() => validateChange(active, cycle)).toThrow(expect.objectContaining({ code: "EXTENSION_SERVICE_CYCLE", params: { services: "a → b → a" } }));
  expect(resolveServices([source]).links[0].diagnostic?.params?.reason).toBe("MISSING");
});

const actor = { userId: "user", name: "用户", email: "user@example.test", platformAdmin: false, permissions: {} };
const identity = { actor: async () => actor, membership: async () => null };

test("同一调用方的其他功能不能拿到必选服务代理或伪造调用", async () => {
  let calls = 0;
  const target = exposeServices("docs", { provides: { docs: provide } }, {
    docs: { get: () => ({ value: String(++calls) }) },
  }, () => true);
  await using report = await runningReport();
  const router = serviceRouter(resolveServices([source, target]), report.live, [target], async () => true, identity);
  const scope = router.scope(source.id);
  const subject = { actor: { kind: "user" as const, userId: actor.userId }, requestId: crypto.randomUUID(), refresh: async () => actor };
  try {
    const denied = scope(AbortSignal.timeout(3000), subject, new Set())!;
    expect(denied.methods.lookup).toBeUndefined();
    await expect(denied.call("lookup", "get", { id: "doc" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const allowed = scope(AbortSignal.timeout(3000), subject, new Set(["services.lookup"]))!;
    expect(await allowed.call("lookup", "get", { id: "doc" })).toEqual({ value: "1" });
  } finally { router.close(); }
});

test("资源入口只因直接必选服务失效而隐藏", () => {
  const enabled = entryCheck({
    search: [{ key: "services.index", optional: true }],
    rebuild: [{ key: "services.index", optional: false }],
  }, () => false);
  expect(enabled("search")).toBe(true);
  expect(enabled("rebuild")).toBe(false);
});

test("必选下游熔断时撤下上游可选代理并拒绝存量代理，重连后恢复，故障不跨可选边传播", async () => {
  const leaf = { ...contract, contract: "index.read" };
  const worker = new ExtensionWorker({ installationId: "index", handlers: ["exit"], resources: [], schedules: [], services: { index: ["get"] },
    source: `export function activate(){return {handlers:{exit(){process.exit(2)}},services:{index:{get:()=>({value:'ok'})}}}}` },
    "index@1", async () => true, { startup: 3000, heartbeat: 1000, shutdown: 500, window: 30000, delays: [] });
  const index = node("index", { provides: { index: leaf } });
  const client = exposeServices("client", { consumes: { docs: { ...consume, optional: true } } }, {}, () => false);
  const live = new Map([[index.id, { generation: "current", scope: new AbortController(), worker }]]);
  const create = (optional: boolean) => {
    const middle = exposeServices("middle", { provides: { docs: provide }, consumes: { index: { ...leaf, optional } } },
      { docs: { get: () => ({ value: "middle" }) } }, () => true);
    const plan = resolveServices([index, middle, client]);
    const router = serviceRouter(plan, live, [middle, client], async () => true, identity);
    const feature = () => entryCheck({ read: [{ key: "services.docs", optional: false }] },
      () => serviceAvailability(plan, live)(middle.id))("read");
    return { feature, clients: () => router.clients(client, new Request("http://localhost")), close: router.close };
  };
  const required = create(false), optional = create(true);
  try {
    await worker.start();
    const held = (await required.clients()).docs!;
    expect(await held.get({ id: "user" })).toEqual({ value: "middle" });
    await expect(worker.channel.request({ kind: "operation", key: "exit", actor: { userId: "user" }, input: {},
      stream: false, requestId: "crash" }, AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
    expect(worker.health).toBe("tripped");
    expect(required.feature()).toBe(false);
    expect((await required.clients()).docs).toBeUndefined();
    await expect(held.get({ id: "user" })).rejects.toMatchObject({ code: "EXTENSION_SERVICE_UNAVAILABLE" });
    expect(optional.feature()).toBe(true);
    expect(await (await optional.clients()).docs!.get({ id: "user" })).toEqual({ value: "middle" });
    await worker.retry(async () => {});
    expect(required.feature()).toBe(true);
    expect(await (await required.clients()).docs!.get({ id: "user" })).toEqual({ value: "middle" });
  } finally { required.close(); optional.close(); await worker.close(); }
});

test("Worker 已持有的代理在另一必选依赖失联时停止派发，恢复后复用；可选依赖不阻断", async () => {
  await using report = await runningReport();
  const index = node("index", { provides: { search: { ...provide, contract: "index.read" } } });
  const worker = new ExtensionWorker({ installationId: index.id, handlers: ["exit"], resources: [], schedules: [], services: { search: ["get"] },
    source: `export function activate(){return {handlers:{exit(){process.exit(2)}},services:{search:{get:()=>({value:'index'})}}}}` },
    "index@1", async () => true, { startup: 3000, heartbeat: 1000, shutdown: 500, window: 30000, delays: [] });
  report.live.set(index.id, { generation: "index-v1", scope: new AbortController(), worker });
  const seen: string[] = [];
  const target = exposeServices("docs", { provides: { docs: provide } }, {
    docs: { get: ({ input }) => { seen.push(input.id); return { value: input.id }; } },
  }, async (_actor, _alias, _method, input) => {
    // 鉴权开始时健康，在允许执行之前令另一个必选提供方熔断。
    if (input.id === "during" && worker.health === "running") {
      await expect(worker.channel.request({ kind: "operation", key: "exit", actor: { userId: actor.userId }, input: {},
        stream: false, requestId: "crash" }, AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
    }
    return true;
  });
  function create(optional: boolean) {
    const caller = node(source.id, { consumes: { lookup: consume, index: { ...consume, contract: "index.read", optional } } });
    const router = serviceRouter(resolveServices([caller, index, target]), report.live, [target], async () => true, identity);
    const rpc = router.scope(caller.id)(AbortSignal.timeout(5000), {
      actor: { kind: "user", userId: actor.userId }, requestId: crypto.randomUUID(), refresh: async () => actor,
    }, new Set(["services.lookup"]))!;
    return { read: (id: string) => rpc.call("lookup", "get", { id }), close: router.close };
  }
  try {
    await worker.start();
    const required = create(false), optional = create(true);
    try {
      await expect(required.read("during")).rejects.toMatchObject({ code: "EXTENSION_SERVICE_UNAVAILABLE" });
      expect(worker.health).toBe("tripped");
      await expect(required.read("after")).rejects.toMatchObject({ code: "EXTENSION_SERVICE_UNAVAILABLE" });
      expect(await optional.read("optional")).toEqual({ value: "optional" });
      await worker.retry(async () => {});
      expect(await required.read("recovered")).toEqual({ value: "recovered" });
      expect(seen).toEqual(["optional", "recovered"]);
    } finally { required.close(); optional.close(); }
  } finally { await worker.close(); }
});

test("内置服务按原始账号检查资源 ACL，执行中撤权、取消、超限均不能交付", async () => {
  const caller = exposeServices("caller", { consumes: { docs: consume } }, {}, () => false);
  let authorized = true;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const target = exposeServices("docs", { provides: { docs: provide } }, { docs: { async get({ input }) {
    started.resolve();
    await release.promise;
    return { value: input.id };
  } } }, (user, _alias, _method, input) => authorized && input.id === user?.userId);
  const modules = [caller, target];
  const router = serviceRouter(resolveServices(modules), new Map(), modules, async () => true, identity);
  const controller = new AbortController();
  const clients = await router.clients(caller, new Request("http://localhost", { signal: controller.signal }));
  await expect(clients.docs.get({ id: "other" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  const job = clients.docs.get({ id: "user" });
  await started.promise;
  const others = Promise.allSettled(Array.from({ length: 31 }, () => clients.docs.get({ id: "user" })));
  await expect(clients.docs.get({ id: "user" })).rejects.toMatchObject({ code: "EXTENSION_CALL_LIMIT" });
  authorized = false;
  release.resolve();
  await expect(job).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  for (const result of await others) expect(result).toMatchObject({ status: "rejected", reason: { code: "PERMISSION_DENIED" } });
  controller.abort();
  await expect(clients.docs.get({ id: "user" })).rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" });
  router.close();
});

test("打包与内置服务登记都拒绝拼错的消费声明，不静默丢弃", () => {
  const services = { provides: { docs: provide }, consume: { lookup: consume } };
  expect(() => pack({ key: "store", version: "1.0.0", name: "文档", services, contributes: {} },
    "export function activate(){}")).toThrow("manifest.json.services");
  expect(() => exposeServices("store", services, { docs: { get: () => ({ value: "x" }) } }, () => true))
    .toThrow("Invalid service declaration");
});

test("内置服务注册不能混用后台和组织权限、重用别名或声明未提供的方法", () => {
  const handlers = { docs: { get: () => ({ value: "x" }) } };
  for (const invalid of [{ access: "organization" as const }, { requires: ["extension.manage"] }]) {
    const docs = { ...provide, ...invalid, background: ["get"] };
    expect(() => exposeServices("docs", { provides: { docs } }, handlers, () => true)).toThrow("Background calls");
  }
  expect(() => exposeServices("docs", { provides: { docs: { ...provide, background: ["delete"] } } }, handlers, () => true))
    .toThrow("Background calls");
  expect(() => exposeServices("docs", { provides: { docs: provide }, consumes: { docs: { ...consume, contract: "other.read" } } },
    handlers, () => true)).toThrow("alias");
});

test("内置调用方复用参数对象时，异步 ACL 和处理器始终使用最初的资源 ID", async () => {
  const caller = exposeServices("caller", { consumes: { docs: consume } }, {}, () => false);
  const authorized = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const target = exposeServices("docs", { provides: { docs: provide } }, { docs: { get: ({ input }) => {
    seen.push(input.id);
    return { value: input.id };
  } } }, async (_, _alias, _method, input) => {
    const allowed = input.id === "owned";
    authorized.resolve();
    await release.promise;
    return allowed;
  });
  const modules = [caller, target];
  const router = serviceRouter(resolveServices(modules), new Map(), modules, async () => true, identity);
  try {
    const api = await router.clients(caller, new Request("http://localhost"));
    const input = { id: "owned" };
    const result = api.docs.get(input);
    await Promise.race([authorized.promise, result.then(() => { throw Error("未执行授权"); })]);
    input.id = "other";
    release.resolve();
    expect(await result).toEqual({ value: "owned" });
    expect(seen).toEqual(["owned"]);
  } finally { release.resolve(); router.close(); }
});

test("通道拒绝不扣最后一次派发额度，已经派发的失败调用占用额度", async () => {
  const worker = new ExtensionWorker({ installationId: provider.id, handlers: ["hold"], services: { search: ["get"] },
    schedules: [], resources: [], source: `export function activate(){return {handlers:{async *hold(){}},
      services:{search:{get:({input})=>input.id==='invalid'?{}:{value:input.id}}}}}` }, "store@1", async () => true);
  await using report = await runningReport();
  report.live.set(provider.id, { worker, generation: "current", scope: new AbortController() });
  const router = serviceRouter(resolveServices([source, provider]), report.live, [], async () => true, identity);
  const slots = new AbortController();
  try {
    await worker.start();
    const rpc = router.scope(source.id)(AbortSignal.timeout(3000), {
      actor: { kind: "user", userId: actor.userId }, requestId: crypto.randomUUID(), refresh: async () => actor,
      delivery: { calls: 255, bytes: 0, checks: [] },
    }, new Set(["services.lookup"]))!;
    // 尚未读取的 SSE 已占用槽；取消时无需等待进程调度。
    for (let i = 0; i < 32; i++) worker.channel.stream({ kind: "operation", key: "hold", stream: true, input: {},
      requestId: crypto.randomUUID(), actor: { userId: actor.userId } }, slots.signal, () => ({ authorize: async () => {} }));
    const read = (id: string) => rpc.call("lookup", "get", { id });
    await expect(read("retry")).rejects.toMatchObject({ code: "EXTENSION_CALL_LIMIT" });
    slots.abort();
    await expect(read("invalid")).rejects.toMatchObject({ code: "EXTENSION_CONTRACT_INVALID", status: 502 });
    await expect(read("next")).rejects.toMatchObject({ code: "EXTENSION_SERVICE_RECHECK_LIMIT" });
  } finally { slots.abort(); router.close(); await worker.close(); }
});

test("同一 HTTP 操作的并发调用共享复核额度，超限不执行处理器，新操作不受影响", async () => {
  let calls = 0;
  const target = exposeServices("docs", { provides: { docs: provide } }, {
    docs: { get: () => ({ value: String(++calls) }) },
  }, () => true);
  await using report = await runningReport();
  const router = serviceRouter(resolveServices([source, target]), report.live, [target], async () => true, identity);
  const operation = () => router.scope(source.id)(new AbortController().signal, {
    actor: { kind: "user", userId: actor.userId }, requestId: crypto.randomUUID(), refresh: async () => actor,
    delivery: { calls: 0, bytes: 0, checks: [] },
  }, new Set(["services.lookup"]))!;
  try {
    const first = operation();
    const read = () => first.call("lookup", "get", { id: "doc" });
    for (let i = 0; i < 255; i++) await read();
    const results = await Promise.allSettled([read(), read()]);
    expect(results.filter(r => r.status === "rejected")).toMatchObject([{ reason: { status: 422, code: "EXTENSION_SERVICE_RECHECK_LIMIT" } }]);
    expect(calls).toBe(256);
    const next = operation();
    const id = "文".repeat(Math.floor((1024 * 1024 - 9) / 3)) + "a";
    for (let i = 0; i < 4; i++) await next.call("lookup", "get", { id });
    await expect(next.call("lookup", "get", { id: "" })).rejects.toMatchObject({ status: 422, code: "EXTENSION_SERVICE_RECHECK_LIMIT" });
    expect(calls).toBe(260);
  } finally { router.close(); }
});

test("后台只获得提供方开放且消费方声明的方法，无需管理员勾选", async () => {
  const target = exposeServices("docs", { provides: { docs: { ...provide, background: ["get"] } } }, {
    docs: { get: ({ actor }) => ({ value: actor.kind === "service" ? actor.installationId : "wrong" }) },
  }, user => !user);
  await using report = await runningReport();
  {
    const plan = resolveServices([source, target]);
    const router = serviceRouter(plan, report.live, [target], async () => true, identity);
    const bind = () => router.scope(source.id)(new AbortController().signal, { actor: { kind: "service", installationId: source.id },
      requestId: "task", refresh: async () => null }, new Set(["services.lookup"]))!;
    const scope = bind();
    const call = scope.call("lookup", "get", { id: "report" });
    await expect(call).resolves.toEqual({ value: "report" });
    await expect(scope.call("lookup", "delete", {})).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    router.close();
  }
});
