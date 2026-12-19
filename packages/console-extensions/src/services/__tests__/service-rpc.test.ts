import { expect, test } from "bun:test";
import { compileServices, pack, z, type Extension } from "@mothership/console-sdk";
import { emptyPolicy, publishedPolicy, recoverBindings, resolveServices, validateChange, type ServiceNode } from "../service-plan";
import { featureCheck } from "../runtime";
import { exposeServices, serviceRouter } from "../service-rpc";

const method = { input: z.strictObject({ id: z.string() }), output: z.strictObject({ value: z.string() }) };
const contract = { contract: "docs.lookup", methods: { get: method }, version: "1.0.0" };
const provide = { ...contract, access: "authenticated" as const, implements: true as const };
const consume = { ...contract, version: "^1" };
function node(id: string, declaration: NonNullable<Extension["services"]>): ServiceNode {
  return { id, key: id, ...compileServices(declaration) };
}
const source = node("report", { consumes: { lookup: consume } });
const provider = node("store", { provides: { search: provide } });

test("版本范围只在同一提供方内择优，拒绝重号、保留命名空间、签名漂移和静默改投", () => {
  const versions = node("versions", { provides: { first: provide, second: { ...provide, version: "2.1.0" } } });
  const consumer = node("report", { consumes: { first: consume, any: { ...consume, version: "*" } } });
  const plan = resolveServices([consumer, versions], emptyPolicy());
  expect(plan.routes.get("report")?.get("first")?.alias).toBe("first");
  expect(plan.routes.get("report")?.get("any")?.alias).toBe("second");
  const wrong = node("wrong", { provides: { search: { ...provide, methods: { get: { ...method, output: z.strictObject({ value: z.number() }) } } } } });
  const newer = node("newer", { provides: { search: { ...provide, version: "2.0.0" } } });
  expect(resolveServices([source, wrong, newer], emptyPolicy()).links[0].issue).toBe("incompatible");
  const mismatch = (target: ServiceNode) => resolveServices([source, target], emptyPolicy()).links[0].diagnostic?.params;
  expect(mismatch(newer)).toMatchObject({ reason: "VERSION", declared: "^1", current: "2.0.0", services: "newer" });
  expect(mismatch(wrong)).toMatchObject({ reason: "OUTPUT", method: "get" });
  expect(mismatch(node("write", { provides: { docs: { ...provide, methods: { put: method } } } }))).toMatchObject({ reason: "METHOD", method: "get" });
  const input = z.strictObject({ key: z.number() });
  expect(mismatch(node("other", { provides: { docs: { ...provide, methods: { get: { ...method, input } } } } })))
    .toMatchObject({ reason: "INPUT", method: "get" });
  expect(resolveServices([source, provider, versions], emptyPolicy()).links[0].issue).toBe("ambiguous");
  expect(resolveServices([source, provider], { ...emptyPolicy(), pins: { "report/lookup/docs.lookup": "versions" } }).blocked.has("report")).toBe(true);
  const official = node("other", { provides: { search: { ...provide, contract: "mothership.identity.session" } } });
  expect(() => resolveServices([official], emptyPolicy())).toThrow("replacement");
  expect(() => pack({ key: "docs", host: "^2", name: "文档", version: "1.0.0", contributes: {},
    services: { provides: { first: provide, duplicate: { ...provide, version: "1.2.0" } } } }, "export function activate(){}"))
    .toThrow("duplicate");
});

test("独立声明的嵌套对象和枚举顺序不影响兼容性，必填、枚举与数量约束仍需一致", () => {
  const output = z.strictObject({ items: z.array(z.strictObject({ id: z.string(), state: z.enum(["ok", "new"]) }).nullable()).max(5) });
  const reader = node("reader", { consumes: { docs: { ...consume, methods: { get: { output } } } } });
  const resolve = (id: z.ZodType, state = z.enum(["new", "ok"] as string[]), limit = 5) => {
    const output = z.strictObject({ items: z.array(z.strictObject({ state, id }).nullable()).max(limit) });
    const store = node("store", { provides: { docs: { ...provide, methods: { get: { output } } } } });
    return resolveServices([reader, store], emptyPolicy()).links[0];
  };
  expect(resolve(z.string()).provider).toBe("store");
  for (const link of [resolve(z.string().optional()), resolve(z.string(), z.enum(["new", "bad"] as string[])), resolve(z.string(), undefined, 6)])
    expect(link.diagnostic?.params?.reason).toBe("OUTPUT");
});

test("多主版本平时选最高版本，切换失败只恢复签名仍兼容的历史精确版本", () => {
  const client = node("report", { consumes: { lookup: { ...consume, version: "*" } } });
  const old = resolveServices([client, provider], emptyPolicy());
  const policy = publishedPolicy(emptyPolicy(), old);
  const alternate = node("alternate", { provides: { lookup: provide } });
  policy.overrides[old.links[0].id] = alternate.id;
  const newer = { ...provide, version: "2.0.0" };
  for (const original of [provide, { ...provide, methods: { get: { ...method, output: z.strictObject({ value: z.number() }) } } }]) {
    const multi = node(provider.id, { provides: { latest: newer, original } });
    const nodes = [client, multi, alternate];
    const staged = resolveServices(nodes, policy);
    expect(staged.links[0].choices.find(c => c.id === provider.id)?.version).toBe("2.0.0");
    const recovered = recoverBindings(nodes, policy, staged, new Set([alternate.id]), new Map());
    if (original === provide) {
      expect(recovered.routes.get(client.id)?.get("lookup")).toMatchObject({ alias: "original", offer: { version: "1.0.0" } });
      expect(recovered.blocked.has(client.id)).toBe(false);
    } else expect(recovered.blocked.has(client.id)).toBe(true);
  }
});

test("可选缺失不阻止启动；实际绑定后的环展示完整链，传递阻止必选消费者", () => {
  const a = node("a", { provides: { a: provide }, consumes: { other: { ...consume, contract: "other.search", optional: true } } });
  const b = node("b", { provides: { b: { ...provide, contract: "other.search" } }, consumes: { docs: consume } });
  const active = resolveServices([a, source], emptyPolicy());
  expect(active.blocked.size).toBe(0);
  const cycle = resolveServices([a, b, source], emptyPolicy());
  expect(cycle.blocked.has("report")).toBe(true);
  expect(() => validateChange(active, cycle)).toThrow(expect.objectContaining({ code: "EXTENSION_SERVICE_CYCLE", params: { services: "a → b → a" } }));
  expect(resolveServices([source], emptyPolicy()).links[0].issue).toBe("missing");
});

const actor = { userId: "user", name: "用户", email: "user@example.test", platformAdmin: false, permissions: {} };
const identity = { actor: async () => actor, membership: async () => null };

test("多层共享功能在一次投影只求值一次，下一次能感知服务失效", () => {
  const features: NonNullable<Parameters<typeof featureCheck>[0]> = { leaf: { name: "搜索", requires: ["services.search"] } };
  let deps = ["features.leaf"];
  for (let i = 0; i < 40; i++) {
    for (const key of ["a", "b"]) features[key + i] = { name: key, requires: deps };
    deps = [`features.a${i}`, `features.b${i}`];
  }
  let reads = 0;
  const enabled = featureCheck(features, () => ++reads === 1);
  expect(enabled("a39")).toBe(true);
  expect(enabled("b39")).toBe(true);
  expect(reads).toBe(1);
  expect(featureCheck(features, () => false)("a39")).toBe(false);
});

test("共享声明和已生效权限不能放宽，回退不能改投第三方或带回已撤销的授权", () => {
  const strict = { ...provide, access: "organizationAdmin" as const, requires: ["organizationExtension.manage"] };
  const consumer = node("report", { consumes: { lookup: { ...consume, access: strict.access, requires: strict.requires } } });
  const original = node("a", { provides: { docs: strict } });
  const weak = node("b", { provides: { docs: { ...strict, requires: [] } } });
  const providers = [original, weak, provider];
  expect(resolveServices([consumer, ...providers], emptyPolicy()).links[0].choices.map(c => c.id)).toEqual(["a"]);
  const first = resolveServices([source, original], emptyPolicy());
  const policy = publishedPolicy(emptyPolicy(), first);
  const id = first.links[0].id;
  policy.overrides[id] = "b";
  expect(resolveServices([source, ...providers], policy).blocked.has(source.id)).toBe(true);
  expect(resolveServices([source, ...providers], policy).links[0].diagnostic?.params).toMatchObject({ reason: "PERMISSION", services: "b" });
  const replacement = node("b", { provides: { docs: strict } });
  const nodes = [source, original, replacement, node("c", { provides: { docs: strict } })];
  const recovered = recoverBindings(nodes, policy, resolveServices(nodes, policy), new Set(["b"]), new Map());
  expect(recovered.links[0].provider).toBe("a");
  expect(policy.overrides[id]).toBe("b");
  const failed = recoverBindings(nodes, policy, resolveServices(nodes, policy), new Set(["a", "b"]), new Map());
  expect(failed.blocked.has(source.id)).toBe(true);
  const background = { ...provide, background: ["get"] };
  const jobs = [source, node("a", { provides: { docs: background } }), node("b", { provides: { docs: background } })];
  const originalPolicy = emptyPolicy();
  originalPolicy.overrides[id] = "a";
  originalPolicy.grants[id] = { provider: "a", version: provide.version, methods: ["get"] };
  const updated = publishedPolicy(originalPolicy, resolveServices(jobs, originalPolicy));
  updated.overrides[id] = "b";
  delete updated.grants[id];
  const restored = recoverBindings(jobs, updated, resolveServices(jobs, updated), new Set(["b"]), new Map());
  expect(restored.links[0]).toMatchObject({ provider: "a", background: [] });
});

test("替换平台契约仍在执行前后调用原模块 ACL，拒绝错误主版本与降权实现", async () => {
  const api = { ...provide, contract: "mothership.docs.lookup" };
  let permitted = false, calls = 0;
  const owner = exposeServices("docs", { provides: { original: api } }, {
    original: { get: () => ({ value: "original" }) },
  }, (_user, alias, method, input) => permitted && alias === "original" && method === "get" && input.id === "user", [api.contract]);
  const replacement = exposeServices("custom", { provides: { custom: api } }, {
    custom: { get: () => { calls++; permitted = false; return { value: "private" }; } },
  }, () => true);
  const client = exposeServices("client", { consumes: { docs: { ...consume, contract: api.contract, version: "*" } } }, {}, () => false);
  const foreign = node("foreign", { provides: { docs: { ...api, version: "2.0.0" } } });
  const modules = [owner, replacement, client];
  const plan = resolveServices([...modules, foreign], { ...emptyPolicy(), defaults: { [api.contract]: replacement.id } });
  expect(plan.links[0].choices.map(c => c.id)).toEqual([owner.id, replacement.id]);
  const router = serviceRouter(plan, new Map(), modules, async () => true, identity);
  const clients = await router.clients(client, new Request("http://localhost"));
  await expect(clients.docs.get({ id: "user" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(calls).toBe(0);
  permitted = true;
  await expect(clients.docs.get({ id: "user" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(calls).toBe(1);
  router.close();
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
  const router = serviceRouter(resolveServices(modules, emptyPolicy()), new Map(), modules, async () => true, identity);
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

test("仅发布成功的绑定才会固定；失败后新增第二个实现不能自动选中任意一家", () => {
  const alternate = node("other", { provides: { search: provide } });
  const nodes = [source, provider];
  for (const id of [source.id, provider.id]) {
    const policy = emptyPolicy();
    const failed = recoverBindings(nodes, policy, resolveServices(nodes, policy), new Set([id]), new Map());
    const after = publishedPolicy(policy, failed);
    expect(resolveServices([...nodes, alternate], after).links[0].issue).toBe("ambiguous");
    const success = publishedPolicy(after, resolveServices(nodes, after));
    expect(resolveServices([...nodes, alternate], success).links[0].provider).toBe(provider.id);
  }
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
  const router = serviceRouter(resolveServices(modules, emptyPolicy()), new Map(), modules, async () => true, identity);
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

test("后台调用需要方法和绑定双重授权，切换服务版本后原授权失效", async () => {
  const target = exposeServices("docs", { provides: { docs: { ...provide, background: ["get"] } } }, {
    docs: { get: ({ actor }) => ({ value: actor.kind === "service" ? actor.installationId : "wrong" }) },
  }, user => !user);
  for (const version of [undefined, "1.1.0", "1.0.0"]) {
    const policy = emptyPolicy();
    if (version) policy.grants["report/lookup/docs.lookup"] = { provider: target.id, version, methods: ["get"] };
    const router = serviceRouter(resolveServices([source, target], policy), new Map(), [target], async () => true, identity);
    const scope = router.scope(source.id)(new AbortController().signal, { actor: { kind: "service", installationId: source.id },
      requestId: "task", refresh: async () => null })!;
    const call = scope.call("lookup", "get", { id: "report" });
    if (version === "1.0.0") await expect(call).resolves.toEqual({ value: "report" });
    else await expect(call).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(scope.call("lookup", "delete", {})).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    router.close();
  }
});
