import { expect, test } from "bun:test";
import { compileServices, pack, z, type Extension } from "@mothership/console-sdk";
import { emptyPolicy, publishedPolicy, recoverBindings, resolveServices, validateChange, type ServiceNode } from "../service-plan";
import { featureCheck } from "../runtime";
import { exposeServices, serviceAvailability, serviceRouter } from "../service-rpc";
import { ExtensionWorker } from "../worker/supervisor";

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
  const policy = publishedPolicy(emptyPolicy(), old, new Set());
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

test("恢复其中一条绑定会成环时，独立的必选绑定仍按上次成功版本恢复", () => {
  const report = { ...provide, contract: "report.read" };
  const reader = node("reader", { provides: { report }, consumes: { docs: consume } });
  const other = node("other", { consumes: { docs: consume } });
  const store = (id: string) => node(id, { provides: { docs: provide } });
  const upgraded = node("first", { provides: { docs: provide }, consumes: { report: { ...consume, contract: report.contract, optional: true } } });
  const policy = emptyPolicy();
  const first = "reader/docs/docs.lookup", second = "other/docs/docs.lookup";
  policy.overrides = { [first]: "first", [second]: "second" };
  const previous = publishedPolicy(policy, resolveServices([reader, other, store("first"), store("second")], policy), new Set());
  previous.overrides = { [first]: "broken", [second]: "unavailable" };
  for (const consumers of [[reader, other], [other, reader]]) {
    const nodes = [...consumers, upgraded, store("second"), store("broken"), store("unavailable")];
    const plan = recoverBindings(nodes, previous, resolveServices(nodes, previous), new Set(["broken", "unavailable"]), new Map());
    expect(plan.cycles).toEqual([]);
    expect(plan.blocked.has(reader.id)).toBe(true);
    expect(plan.blocked.has(other.id)).toBe(false);
    expect(plan.routes.get(other.id)?.get("docs")?.node.id).toBe("second");
    expect(previous.overrides[second]).toBe("unavailable");
  }
});

test("另一组回退成环时，必须同时改向的两条绑定仍成组恢复，交换输入顺序不改变路由", () => {
  const report = { ...provide, contract: "report.read" };
  const x = node("x", { provides: { report }, consumes: { docs: consume } });
  const y = node("y", { provides: { docs: provide }, consumes: { report: { ...consume, contract: report.contract } } });
  const z = node("z", { provides: { report } });
  const broken = node("broken", { provides: { docs: provide } });
  const other = { ...provide, contract: "other.read" };
  const reverse = { ...provide, contract: "reverse.read" };
  const reader = node("reader", { provides: { reverse }, consumes: { other: { ...consume, contract: other.contract } } });
  const old = node("old", { provides: { other } });
  const upgraded = node("old", { provides: { other }, consumes: { reverse: { ...consume, contract: reverse.contract, optional: true } } });
  const dead = node("dead", { provides: { other } });
  const policy = emptyPolicy();
  const first = "x/docs/docs.lookup", second = "y/report/report.read", third = "reader/other/other.read";
  policy.overrides = { [first]: "y", [second]: "z", [third]: "old" };
  const saved = publishedPolicy(policy, resolveServices([x, y, z, reader, old], policy), new Set());
  saved.overrides = { [first]: "broken", [second]: "x", [third]: "dead" };
  // 目标 Y → X → broken。单独恢复 X → Y 会成环，但整组 X → Y → Z 合法。
  const nodes = [x, y, z, broken, reader, upgraded, dead];
  for (const order of [nodes, [...nodes].reverse()]) {
    const plan = recoverBindings(order, saved, resolveServices(order, saved), new Set(["broken", "dead"]), new Map());
    expect(plan.cycles).toEqual([]);
    expect(plan.blocked).toEqual(new Set(["reader", "dead", "broken"]));
    expect(plan.routes.get("x")?.get("docs")?.node.id).toBe("y");
    expect(plan.routes.get("y")?.get("report")?.node.id).toBe("z");
  }
});

test("历史实现的必选下游失效时保留可用路由，另一条必选边同时恢复也不能误改投或恢复撤销的授权", () => {
  const dependency = { ...provide, contract: "index.read" };
  const extra = { ...provide, contract: "extra.read" };
  const docs = { ...provide, background: ["get"] };
  const original = node("original", { provides: { docs } });
  const old = node("original", { provides: { docs }, consumes: { index: { ...consume, contract: dependency.contract } } });
  const replacement = node("replacement", { provides: { docs } });
  const index = node("index", { provides: { index: dependency } });
  const backup = node("backup", { provides: { extra } });
  const selected = node("selected", { provides: { extra } });
  const main = "client/docs/docs.lookup", other = "client/extra/extra.read";
  for (const optional of [false, true]) {
    const client = node("client", { consumes: { docs: { ...consume, optional }, extra: { ...consume, contract: extra.contract } } });
    const policy = emptyPolicy();
    policy.overrides = { [main]: original.id, [other]: backup.id };
    policy.grants[main] = { provider: original.id, version: docs.version, methods: ["get"] };
    const saved = publishedPolicy(policy, resolveServices([client, original, backup], policy), new Set());
    saved.overrides = { [main]: replacement.id, [other]: selected.id };
    delete saved.grants[main];
    for (const downstream of ["missing", "failed", "healthy"]) for (const otherFailed of [false, true]) {
      const nodes = [client, old, replacement, backup, selected];
      if (downstream !== "missing") nodes.push(index);
      const absent = new Set<string>();
      if (downstream === "failed") absent.add(index.id);
      if (otherFailed) absent.add(selected.id);
      // replacement 的目标升级失败，但同一安装的旧版能提供兼容实现。
      for (const order of [nodes, [...nodes].reverse()]) {
        const result = recoverBindings(order, saved, resolveServices(order, saved), absent, new Map([[replacement.id, true]]));
        expect(result.blocked.has(client.id)).toBe(false);
        expect(result.routes.get(client.id)?.get("docs")?.node.id).toBe(downstream === "healthy" ? original.id : replacement.id);
        expect(result.routes.get(client.id)?.get("docs")?.background).toEqual([]);
        expect(result.routes.get(client.id)?.get("extra")?.node.id).toBe(otherFailed ? backup.id : selected.id);
        const published = publishedPolicy(saved, result, new Set([replacement.id]));
        expect(published.grants).toEqual({});
        // 原实现自身的唯一索引服务在健康时应正常固定，不能把回退保护扩大到整张图。
        expect(published.pins).toEqual(downstream === "healthy" ? { "original/index/index.read": index.id } : {});
        expect(published.overrides).toEqual({ [main]: replacement.id, [other]: selected.id });
      }
    }
  }
});

test("回退导致候选消失时不替管理员消歧或改投，仅原来缺失的依赖允许补齐", () => {
  const alternate = node("other", { provides: { docs: provide } });
  const policy = emptyPolicy();
  const ambiguous = resolveServices([source, provider, alternate], policy);
  const unique = resolveServices([source, provider], policy);
  const missing = resolveServices([source], policy);
  for (const initial of [ambiguous, unique, missing]) {
    const actual = resolveServices([source, alternate], policy, undefined, initial.requested);
    const after = publishedPolicy(policy, actual, new Set([provider.id]));
    expect(after.pins).toEqual({});
    if (initial === missing) {
      expect(actual.routes.get(source.id)?.get("lookup")?.node.id).toBe(alternate.id);
      expect(after.applied[initial.links[0].id].provider).toBe(alternate.id);
    } else {
      expect(actual.blocked.has(source.id)).toBe(true);
      expect(actual.links[0].issue).toBe(initial === ambiguous ? "ambiguous" : "missing");
      expect(after.applied).toEqual({});
    }
  }
});

test("回退按版本集合保留歧义和唯一目标，范围真正改变才按旧声明重新选择", () => {
  const client = (version: string) => node(source.id, { consumes: { lookup: { ...consume, version, optional: true } } });
  const other = node("other", { provides: { docs: provide } });
  const policy = emptyPolicy();
  const ambiguous = resolveServices([client("^1"), provider, other], policy);
  const unique = resolveServices([client("^1"), provider], policy);
  for (const version of ["^1.0.0", "1.x", ">=1.0.0 <2.0.0", "1.0.x || >=1.1.0 <2"]) {
    for (const initial of [ambiguous, unique]) {
      const plan = resolveServices([client(version), other], policy, undefined, initial.requested);
      expect(plan.links[0].issue).toBe(initial === ambiguous ? "ambiguous" : "missing");
      expect(plan.routes.get(source.id)?.has("lookup")).toBe(false);
      expect(plan.blocked.has(source.id)).toBe(false);
      expect(publishedPolicy(policy, plan, new Set([source.id])).applied).toEqual({});
    }
  }
  // 即使当前只装了 1.0.0，也不能把相交、单向包含或仅预发布资格不同的范围当成等价。
  for (const version of [">=0.9.0 <1.1.0", "~1.0", "*", ">=1.0.0-beta <2"]) {
    const plan = resolveServices([client(version), other], policy, undefined, ambiguous.requested);
    expect(plan.routes.get(source.id)?.get("lookup")?.node.id).toBe(other.id);
  }
  const v2 = node("v2", { provides: { docs: { ...provide, version: "2.0.0" } } });
  expect(resolveServices([client("^2"), v2], policy, undefined, unique.requested).links[0].provider).toBe(v2.id);
});

test("旧版临时权限不阻断另一主版本恢复，但正式生效过的限制不能靠回退清空", () => {
  const current = node(source.id, { consumes: { lookup: { ...consume, version: "^2" } } });
  const legacy = node("legacy", { provides: { docs: { ...provide, access: "platform", requires: ["extension.manage"] } } });
  const modern = node("modern", { provides: { docs: { ...provide, version: "2.0.0" } } });
  const first = node("first", { provides: { docs: { ...provide, access: "platform" } } });
  for (const prior of [false, true]) {
    let policy = emptyPolicy();
    const id = "report/lookup/docs.lookup";
    if (prior) {
      policy = publishedPolicy(policy, resolveServices([source, first], policy), new Set());
      delete policy.pins[id]; // 管理员清除自动选择，不等于撤销已生效的权限下限。
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const target = resolveServices([current, modern], policy);
      const plan = resolveServices([source, legacy], policy, undefined, target.requested);
      expect(plan.links[0].provider).toBe(legacy.id);
      policy = publishedPolicy(policy, plan, new Set([source.id]));
      expect(policy.pins).toEqual({});
    }
    const repaired = resolveServices([current, modern], policy);
    if (prior) expect(repaired.links[0].diagnostic?.params?.reason).toBe("PERMISSION");
    else {
      expect(repaired.routes.get(source.id)?.get("lookup")?.node.id).toBe(modern.id);
      const after = publishedPolicy(policy, repaired, new Set());
      expect(after.pins[id]).toBe(modern.id);
      expect(after.floors[id]).toMatchObject({ provider: modern.id, access: "authenticated" });
      expect(after.applied[id].temporary).toBeUndefined();
    }
  }
});

test("枚举双调用方的无环切换：健康路由不丢失，历史改向必须可用，节点顺序不影响结果", () => {
  const report = { ...provide, contract: "report.read" };
  const sink = (id: string) => node(id, { provides: { docs: provide, report } });
  const first = "a/docs/docs.lookup", second = "b/report/report.read";
  const choices: Record<string, string>[] = [];
  for (const a of ["b", "left", "right"]) for (const b of ["a", "left", "right"]) {
    if (a !== "b" || b !== "a") choices.push({ [first]: a, [second]: b });
  }
  for (const optionalA of [false, true]) for (const optionalB of [false, true]) {
    const a = node("a", { provides: { report }, consumes: { docs: { ...consume, optional: optionalA } } });
    const b = node("b", { provides: { docs: provide }, consumes: { report: { ...consume, contract: report.contract, optional: optionalB } } });
    const nodes = [a, b, sink("left"), sink("right")];
    const orders = [nodes, [...nodes].reverse()];
    for (const before of choices) {
      const initial = { ...emptyPolicy(), overrides: before };
      const previous = publishedPolicy(initial, resolveServices(nodes, initial), new Set());
      for (const overrides of choices) for (const unavailable of [new Set(["left"]), new Set(["right"]), new Set(["left", "right"])]) {
        const policy = { ...previous, overrides };
        const outcomes = orders.map(order => {
          const plan = recoverBindings(order, policy, resolveServices(order, policy), unavailable, new Map());
          expect(plan.cycles).toEqual([]);
          for (const link of plan.links) {
            const id = link.provider!;
            if (id !== overrides[link.id]) {
              expect(id).toBe(before[link.id]);
              expect(plan.blocked.has(id)).toBe(false);
            }
            if (!link.optional && !plan.blocked.has(link.consumer)) expect(plan.blocked.has(id)).toBe(false);
          }
          // 独立按两跳拓扑判断目标能否工作，不用恢复算法生成期望值。
          const okA = optionalA || !unavailable.has(overrides[first]) && (overrides[first] !== "b" || optionalB || !unavailable.has(overrides[second]));
          const okB = optionalB || !unavailable.has(overrides[second]) && (overrides[second] !== "a" || optionalA || !unavailable.has(overrides[first]));
          if (okA) expect(plan.blocked.has("a")).toBe(false);
          if (okB) expect(plan.blocked.has("b")).toBe(false);
          return [plan.routes.get("a")?.get("docs")?.node.id, plan.routes.get("b")?.get("report")?.node.id, [...plan.blocked].sort()];
        });
        expect(outcomes[0]).toEqual(outcomes[1]);
      }
    }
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
    const plan = resolveServices([index, middle, client], emptyPolicy());
    const router = serviceRouter(plan, live, [middle, client], async () => true, identity);
    const feature = () => featureCheck({ read: { name: "阅读", requires: ["services.docs"] } },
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

test("共享声明和已生效权限不能放宽，回退不能改投第三方或带回已撤销的授权", () => {
  const strict = { ...provide, access: "organizationAdmin" as const, requires: ["organizationExtension.manage"] };
  const consumer = node("report", { consumes: { lookup: { ...consume, access: strict.access, requires: strict.requires } } });
  const original = node("a", { provides: { docs: strict } });
  const weak = node("b", { provides: { docs: { ...strict, requires: [] } } });
  const providers = [original, weak, provider];
  expect(resolveServices([consumer, ...providers], emptyPolicy()).links[0].choices.map(c => c.id)).toEqual(["a"]);
  const first = resolveServices([source, original], emptyPolicy());
  const policy = publishedPolicy(emptyPolicy(), first, new Set());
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
  const updated = publishedPolicy(originalPolicy, resolveServices(jobs, originalPolicy), new Set());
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
    const after = publishedPolicy(policy, failed, new Set());
    expect(resolveServices([...nodes, alternate], after).links[0].issue).toBe("ambiguous");
    const success = publishedPolicy(after, resolveServices(nodes, after), new Set());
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

test("同一 HTTP 操作的并发调用共享复核额度，超限不执行处理器，新操作不受影响", async () => {
  let calls = 0;
  const target = exposeServices("docs", { provides: { docs: provide } }, {
    docs: { get: () => ({ value: String(++calls) }) },
  }, () => true);
  const router = serviceRouter(resolveServices([source, target], emptyPolicy()), new Map(), [target], async () => true, identity);
  const operation = () => router.scope(source.id)(new AbortController().signal, {
    actor: { kind: "user", userId: actor.userId }, requestId: crypto.randomUUID(), refresh: async () => actor,
    delivery: { calls: 0, bytes: 0, checks: [] },
  })!;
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
