import { expect, test } from "bun:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { defineExtension, featureDependencies, maxBytes, mismatch, pack, unpack, z } from "../index";
import type { Activate, BackgroundClients, Clients, Handlers, ScheduleInvocation, TypedServices } from "../server";
import type { Register, WebHost } from "../web";

const base = { name: "品牌", key: "brand", version: "1.0.0", host: "^2" };
const manifest = { ...base, contributes: { appearance: { name: "ACME" } } };
const page = { ...base, contributes: { pages: [{ key: "settings", title: "Sample" }] } };
const server = 'throw Error("静态检查不能执行入口"); export function activate(){}';
const web = "export function register(){}";
const models = { chat: { name: "问答", purpose: "摘要", type: "chat" as const, stream: false } };
const storage = { docs: { purpose: "文档", permissions: ["read" as const] } };
const ask = defineExtension({ ...base, contributes: { operations: [
  { key: "ask", method: "POST", input: z.strictObject({ query: z.string().min(1), limit: z.int().min(1).optional() }),
    output: z.strictObject({ hits: z.array(z.strictObject({ label: z.enum(["a", "b"]).nullable() })).max(2) }) },
  { key: "progress", method: "POST", stream: true, output: z.strictObject({ step: z.number() }) },
] } });

test("不同功能可直接共享能力，不能通过必选或可选功能引用间接取得能力", () => {
  const query = { name: "问答", requires: ["models.chat"] };
  const extension = { ...ask, capabilities: { models }, contributes: { operations: [{ ...ask.contributes.operations[0], feature: "ask" }] } };
  const valid = pack({ ...extension, features: { ask: query, search: { name: "搜索", optional: ["models.chat"] } } }, server);
  expect(featureDependencies(unpack(valid).manifest.features)).toEqual({
    ask: [{ key: "models.chat", optional: false }], search: [{ key: "models.chat", optional: true }],
  });
  for (const kind of ["requires", "optional"]) {
    expect(() => pack({ ...extension, features: { ask: query, search: { name: "搜索", [kind]: ["features.ask"] } } }, server))
      .toThrow(`features.search.${kind}`);
  }
  expect(() => pack({ ...extension, features: { ask: { ...query, optional: ["models.chat"] } } }, server)).toThrow("features.ask.optional");
});

test("共享权限写入消费契约，后台按别名和方法分别检查授权", () => {
  const lookup = { contract: "brand.search", version: "^1", access: "authenticated" as const,
    methods: { find: ask.contributes.operations[0], list: ask.contributes.operations[0] } };
  const extension = defineExtension({ ...ask, features: { query: { name: "查询", requires: ["services.search"] } }, contributes: { operations: [{ ...ask.contributes.operations[0], feature: "query" }, ask.contributes.operations[1]] }, services: { consumes: { search: lookup } } });
  const { manifest } = unpack(pack(extension, server));
  expect(manifest.services?.consumes?.search.access).toBe("authenticated");
  const scoped = defineExtension({ ...extension, contributes: { operations: [...extension.contributes.operations,
    { key: "info", method: "GET", output: z.strictObject({}) }] } });
  type Operations = Handlers<typeof scoped>;
  type Search = Parameters<Operations["ask"]>[0]["services"]["search"];
  // @ts-expect-error 未关联查询功能的入口不能假定自己也有搜索代理。
  const _unavailable: Search = {} as Parameters<Operations["info"]>[0]["services"]["search"];
  type Progress = Parameters<Handlers<typeof extension>["progress"]>[0];
  // @ts-expect-error 流式响应不能先获取受保护的服务结果再分块交付。
  type _StreamServices = Progress["services"];
  type Job = ScheduleInvocation<typeof extension>;
  const partial: Job["services"] = { search: { find: async () => ({ hits: [] }) } };
  const absent: BackgroundClients<typeof extension> = {};
  // @ts-expect-error 后台只获部分授权，不能按用户调用的完整必选代理使用。
  const required: Clients<typeof extension> = partial;
  expect(required.search.list).toBeUndefined();
  expect(absent.search).toBeUndefined();
  const widened = { ...lookup, optional: true };
  const mixed = defineExtension({ ...ask, features: { query: { name: "查询", requires: ["services.always"], optional: ["services.maybe"] } }, contributes: { operations: [{ ...ask.contributes.operations[0], feature: "query" }] }, services: { consumes: { maybe: widened, always: { ...lookup, optional: false } } } });
  type Mixed = Clients<typeof mixed>;
  const missing: Mixed["maybe"] = undefined;
  // @ts-expect-error 显式 false 保持必选，不能误将所有代理都放宽为可缺失。
  const _invalid: Mixed["always"] = missing;
  expect(unpack(pack(mixed, server)).manifest.services?.consumes?.maybe.optional).toBe(true);
  const flags: { background?: string[] } = { background: ["find"] };
  const provider = defineExtension({ ...ask, services: { provides: { search: { ...lookup, version: "1.0.0", ...flags } } } });
  type Handler = TypedServices<typeof provider>["search"]["find"];
  const _subject: Parameters<Handler>[0]["actor"] = { kind: "service", installationId: "jobs" };
  expect(unpack(pack(provider, server)).manifest.services?.provides?.search.background).toEqual(["find"]);
});
// 仅供 tsc 检查：动态声明仍可打包，但调用前必须按实际功能、身份和授权收窄类型。
function _checkDynamicServices(requires: Array<"services.search">, feature: "query" | "full",
  methods: Record<string, typeof ask.contributes.operations[0]>) {
  const method = ask.contributes.operations[0];
  const lookup = { contract: "source.search", version: "1.0.0", methods: { find: method } };
  const extension = defineExtension({ ...base,
    features: { query: { name: "查询", requires }, full: { name: "检索", requires: ["services.search"] } },
    contributes: { operations: [{ ...method, feature: "query" }, { ...method, key: "dynamic", feature },
      { ...method, key: "full", feature: "full" }] },
    services: { consumes: { search: lookup }, provides: {
      index: { contract: "brand.index", version: "1.0.0", feature: "full", methods, background: ["find"] },
    } },
  });
  type Operations = Handlers<typeof extension>;
  type Proxy = Parameters<Operations["full"]>[0]["services"]["search"];
  // @ts-expect-error 动态数组可能为空，不能按静态元组调用。
  const _query: Proxy = {} as Parameters<Operations["ask"]>[0]["services"]["search"];
  // @ts-expect-error 入口可能选到没有搜索权限的功能。
  const _dynamic: Proxy = {} as Parameters<Operations["dynamic"]>[0]["services"]["search"];
  type Request = Parameters<TypedServices<typeof extension>["index"]["find"]>[0];
  function _handle({ actor, services }: Request) {
    // @ts-expect-error 宽方法键与后台名单有交集，不能假定有用户身份。
    const _user = actor.userId;
    // @ts-expect-error 即使代理存在，后台也可能没有 find 授权。
    services.search?.find({ query: "test" });
    if (actor.kind === "user") return services.search?.find?.({ query: actor.userId });
  }
}

const typedExtension = defineExtension({ ...base, contributes: { operations: [
  ask.contributes.operations[0],
  { key: "status", method: "GET", input: z.strictObject({}), output: z.strictObject({ ready: z.boolean() }) },
  { key: "version", method: "GET", output: z.strictObject({ version: z.string() }) },
  { key: "reset", method: "PUT", output: z.strictObject({}) },
] } });

// 两端入口都必须保留声明推导的类型，不能为满足宿主宽签名而放弃检查。
const _activate: Activate<typeof typedExtension> = () => ({ handlers: {
  ask: ({ input }) => ({ hits: input.query ? [{ label: "a" }] : [] }),
  status: () => ({ ready: true }), version: () => ({ version: "1" }), reset: () => ({}),
} satisfies Handlers<typeof typedExtension> });
const _register: Register<typeof typedExtension> = ({ api }: WebHost<typeof typedExtension>) => {
  const _status: Promise<{ ready: boolean }> = api.call("status");
  api.call("version");
  api.call("reset");
  // @ts-expect-error GET 即使声明了空对象也不发送请求体
  api.call("status", {});
  // @ts-expect-error 结果必须保留声明的字段类型
  const _wrong: Promise<string> = api.call("status");
  return {};
};

// 必须由类型检查拒绝，不能到运行时才发现调用错位。
function _typed({ api }: WebHost<typeof ask>) {
  // @ts-expect-error 未声明的操作
  api.call("other");
  // @ts-expect-error 缺少 query
  api.call("ask", { limit: 1 });
  // @ts-expect-error 流式操作不能作为普通操作使用
  api.call("progress");
  // @ts-expect-error 返回值不是结果列表
  const handler: Handlers<typeof ask>["ask"] = () => ({ hits: true });
  return handler;
}

test("纯声明包确定性、版本限制、旧包拒绝与归档完整性", () => {
  const bytes = pack(manifest);
  expect(bytes).toEqual(pack(manifest));
  expect(unpack(bytes).manifest.key).toBe("brand");
  expect(() => pack({ ...manifest, host: "^1" })).toThrow("host");
  expect(() => unpack(zipSync({ "manifest.json": strToU8('{"format":1}') }, { level: 0 }))).toThrow("manifest.json.format");
  expect(() => unpack(zipSync({ "../server.mjs": bytes }))).toThrow();
  const files = unzipSync(pack(ask, server));
  for (const file of ["contracts.json", "server.mjs"]) {
    const partial = { ...files };
    delete partial[file];
    expect(() => unpack(zipSync(partial, { level: 0 }))).toThrow(file);
  }
  bytes[50] ^= 1;
  expect(() => unpack(bytes)).toThrow();
});

test("格式 2 仅用 entry 声明入口，拒绝额外的顶层运行时字段", () => {
  const files = unzipSync(pack(ask, server));
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  expect(raw.entry).toEqual({ server: "server.mjs" });
  expect(raw).not.toHaveProperty("server");
  const body = strToU8(JSON.stringify({ ...raw, server: { runtime: "worker", contract: 1 } }));
  expect(() => unpack(zipSync({ ...files, "manifest.json": body }, { level: 0 }))).toThrow("manifest.json");
});

test("完整 ZIP 上限 64 MiB，保留大于 4 MiB 的页面", () => {
  expect(maxBytes).toBe(64 * 1024 * 1024);
  const code = 'export function register(){return "' + "a".repeat(4 * 1024 * 1024) + '"}';
  expect(unpack(pack(page, undefined, code)).web).toBe(code);
  expect(() => unpack(new Uint8Array(maxBytes + 1))).toThrow("64 MiB");
});

test("入口必须独立且导出匹配，不执行入口，重复键拒绝", () => {
  expect(() => pack(page, undefined, "export function mount(){}")).toThrow("register");
  for (const code of ['import React from "react"; export function register(){return React}',
    'export function register(){ return import("https://example.invalid/x") }'])
    expect(() => pack(page, undefined, code)).toThrow("独立模块");
  const pages = page.contributes.pages;
  expect(() => pack({ ...page, contributes: { pages: [...pages, ...pages] } }, undefined, web)).toThrow("重复");
  expect(unpack(pack(ask, server)).manifest.operations[1].stream).toBe(true);
});

test("普通、流式和服务方法共用严格契约，包括嵌套、空值和上下界", () => {
  const source = { ...ask, services: { provides: { search: { contract: "brand.search", version: "1.0.0", methods: { find: ask.contributes.operations[0] } } } } };
  const contracts = unpack(pack(source, server)).contracts;
  const { input, output } = contracts.operations.ask;
  expect(contracts.services.search.find).toEqual({ input, output });
  expect(mismatch(input, { query: "服务" }, "input")).toBeUndefined();
  expect(mismatch(input, { query: "a", limit: 0 }, "input")).toBe("input.limit");
  expect(mismatch(input, { query: "" }, "input")).toBe("input.query");
  expect(mismatch(output, { hits: [{ label: null }, { label: "b" }] }, "output")).toBeUndefined();
  expect(mismatch(output, { hits: [{ label: "c" }] }, "output")).toBe("output.hits.0.label");
  expect(mismatch(output, { hits: [{ label: "a", extra: true }] }, "output")).toBe("output.hits.0");
  expect(mismatch(contracts.operations.progress.output, { step: false }, "chunk")).toBe("chunk.step");
});

test("可空字段仅在构建时规范化，可选 undefined 与 JSON 省略一致", () => {
  const output = z.strictObject({ note: z.string().nullable(), flag: z.boolean().optional(), list: z.array(z.number().nullable()) });
  const bytes = pack({ ...base, contributes: { operations: [{ key: "status", method: "GET", output }] } }, server);
  const schema = unpack(bytes).contracts.operations.status.output;
  expect(mismatch(schema, { note: null, flag: undefined, list: [1, null] }, "output")).toBeUndefined();
  expect(mismatch(schema, { note: "ok", list: [] }, "output")).toBeUndefined();
  expect(mismatch(schema, { note: undefined, list: [] }, "output")).toBe("output.note");
  expect(mismatch(schema, { note: 1, list: [] }, "output")).toBe("output.note");
  expect(mismatch(schema, { note: null, list: [], extra: undefined }, "output")).toBe("output");
  const files = unzipSync(bytes);
  const raw = JSON.parse(new TextDecoder().decode(files["contracts.json"]));
  raw.operations.status.output.properties.note = { type: ["string", "null"] };
  files["contracts.json"] = strToU8(JSON.stringify(raw));
  expect(() => unpack(zipSync(files, { level: 0 }))).toThrow("operations.status.output.properties.note");
});

test("操作长度按码点校验，单个补充平面字符和 ASCII 的上下界一致", () => {
  for (const text of [z.string().max(1), z.string().min(2)]) {
    const output = z.strictObject({ text });
    const { contracts } = unpack(pack({ ...base, contributes: { operations: [{ key: "status", method: "GET", output }] } }, server));
    for (const value of ["a", "\u{20000}", "a\u{20000}"]) {
      expect(mismatch(contracts.operations.status.output, { text: value }, "output")).toBe(
        text.safeParse(value).success ? undefined : "output.text");
    }
  }
});

test("拒绝不可无损表达的校验、转换、未知依赖和密钥默认值", () => {
  for (const bad of [z.object({}), z.string().refine(async () => true), z.string().transform(v => v.length), z.string().trim(), z.coerce.string()]) {
    const op = { ...ask.contributes.operations[0], input: z.strictObject({ bad }) };
    expect(() => pack({ ...base, contributes: { operations: [op] } }, server)).toThrow("operations.ask.input.bad");
  }
  for (const dep of ["models.missing", "features.one"]) {
    expect(() => pack({ ...manifest, features: { one: { name: "自身", requires: [dep] } } })).toThrow("features.one");
  }
  const token = { type: "secret" as const, title: "密钥", default: "forbidden" };
  expect(() => pack({ ...manifest, config: { token } })).toThrow("config.token");
});

test("流式操作和模型限 POST，文件授权校验到空间", () => {
  expect(() => pack({ ...manifest, capabilities: { models } })).toThrow("POST");
  expect(() => pack({ ...ask, capabilities: { models: {} } }, server)).toThrow("capabilities.models");
  expect(() => pack({ ...ask, capabilities: { models } }, server)).toThrow("capabilities.models.chat");
  const files = unzipSync(pack({ ...ask, features: { query: { name: "问答", requires: ["models.chat"] } }, contributes: { operations: [{ ...ask.contributes.operations[0], feature: "query" }] }, capabilities: { models } }, server));
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  delete raw.capabilities.models.chat.stream;
  expect(() => unpack(zipSync({ ...files, "manifest.json": strToU8(JSON.stringify(raw)) }, { level: 0 })))
    .toThrow("capabilities.models.chat.stream");
  raw.capabilities.models = {};
  expect(() => unpack(zipSync({ ...files, "manifest.json": strToU8(JSON.stringify(raw)) }, { level: 0 }))).toThrow("capabilities.models");
  expect(() => pack({ ...manifest, capabilities: { storage } })).toThrow("服务端操作");
  for (const method of ["GET", "PUT"] as const) {
    const op = { ...ask.contributes.operations[1], method };
    expect(() => pack({ ...base, contributes: { operations: [op] } }, server)).toThrow("POST");
  }
  const op = { ...ask.contributes.operations[0], storage: "missing" };
  expect(() => pack({ ...base, capabilities: { storage }, contributes: { operations: [op] } }, server)).toThrow("ask.storage");
});

test("2.0 锁版包不获传输权限，资源必须绑定可读空间和发布字段", () => {
  const old = unpack(pack({ ...ask, host: "2.0.0" }, server));
  expect(old.manifest.operations[0].transfers).toBeUndefined();
  const operation = { ...ask.contributes.operations[0], transfers: true as const };
  expect(() => pack({ ...base, contributes: { operations: [operation] } }, server)).toThrow("ask.storage");
  const resource = { key: "item", feature: "view", title: "下载", protocol: 1, fields: { path: "文件" }, inputs: { query: "关键词" },
    tool: "download", description: "获取文件", storage: { space: "docs", pathField: "path" } };
  const bundle = { ...base, host: "^2.1", capabilities: { storage }, features: { view: { name: "查看", requires: ["storage.docs"] } },
    contributes: { resources: [resource] } };
  expect(unpack(pack({ ...bundle, host: "2.1.0" }, server)).manifest.resources[0].storage).toEqual(resource.storage);
  expect(() => pack({ ...bundle, host: "2.0.0" }, server)).toThrow("host");
  expect(() => pack({ ...bundle, features: { view: { name: "查看" } } }, server)).toThrow("item.storage");
  expect(() => pack({ ...bundle, capabilities: { storage: { docs: { purpose: "写入", permissions: ["write"] } } } }, server)).toThrow("item.storage");
  for (const binding of [{ space: "other", pathField: "path" }, { space: "docs", pathField: "query" }])
    expect(() => pack({ ...bundle, contributes: { resources: [{ ...resource, storage: binding }] } }, server)).toThrow("item.storage");
});

const catalog = defineExtension({ ...base, host: "^2.2.0", capabilities: { storage },
  features: { view: { name: "查看", requires: ["storage.docs"] } }, contributes: { resources: [
    { key: "search", title: "目录", feature: "view", protocol: 1, fields: {}, inputs: { name: "名称" },
      tool: "search", description: "查询文件", storage: { space: "docs", readAll: true } },
    { key: "file", title: "文件", feature: "view", protocol: 1, fields: { path: "文件" }, inputs: {},
      tool: "download", description: "下载文件", storage: { space: "docs", pathField: "path" } },
  ] } });

// 一个扩展的两个资源各自推导文件接口，避免整空间调用方式污染单文件处理器。
const _catalog: Activate<typeof catalog> = () => ({ resources: {
  search: async ({ storage }) => {
    if (!storage) return "";
    const paths = await storage.list();
    // @ts-expect-error 整空间代理不能写文件
    await storage.write("index", "data");
    // @ts-expect-error 整空间签票必须选择路径
    await storage.createDownloadTicket();
    return JSON.stringify(await storage.createDownloadTicket(paths[0]));
  },
  file: async ({ storage }) => {
    // @ts-expect-error 单文件代理不能切换路径
    await storage?.read("another");
    return JSON.stringify(await storage?.createDownloadTicket());
  },
} });

test("只读空间要求 2.2、明确可读授权和独立功能绑定，拒绝混合声明", () => {
  const [search, file] = catalog.contributes.resources;
  expect(unpack(pack(catalog, server)).manifest.resources.map(r => r.storage)).toEqual([search.storage, file.storage]);
  for (const host of ["2.0.0", "2.1.0", "~2.1.0"]) expect(() => pack({ ...catalog, host }, server)).toThrow("host");
  expect(() => pack({ ...catalog, features: { view: { name: "查看" } } }, server)).toThrow("search.storage");
  expect(() => pack({ ...catalog, capabilities: { storage: { docs: { purpose: "写入", permissions: ["write"] } } } }, server))
    .toThrow("search.storage");
  const other = { ...search, storage: { space: "other", readAll: true as const } };
  expect(() => pack({ ...catalog, contributes: { resources: [other] } }, server)).toThrow("search.storage");
  const files = unzipSync(pack(catalog, server));
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  for (const binding of [{ space: "docs" }, { space: "docs", readAll: false }, { ...file.storage, readAll: true }]) {
    raw.resources[0].storage = binding;
    expect(() => unpack(zipSync({ ...files, "manifest.json": strToU8(JSON.stringify(raw)) }, { level: 0 }))).toThrow("resources.0.storage");
  }
});

test("旧文件操作需把空间关联到入口功能后再打包", () => {
  const view = { key: "view", method: "GET" as const, storage: "docs", output: z.strictObject({}) };
  const legacy = { ...base, capabilities: { storage }, contributes: { operations: [view] } };
  expect(() => pack(legacy, server)).toThrow("view.feature");
  const migrated = pack({ ...legacy, version: "1.0.1", features: { view: { name: "查看", requires: ["storage.docs"] } },
    contributes: { operations: [{ ...view, feature: "view" }] } }, server);
  expect(unpack(migrated).manifest.operations[0]).toMatchObject({ key: "view", storage: "docs", feature: "view" });
});

test("任务可独立申请模型和存储，拒绝缺失声明、秒级计划、重名及越界声明", () => {
  const task = { key: "daily", title: "日报", feature: "daily", cron: "0 8 * * 1-5", storage: "docs" };
  const data = { ...base, features: { daily: { name: "日报", requires: ["models.chat", "scheduler", "storage.docs"] } }, capabilities: { scheduler: { purpose: "日报" }, models, storage }, contributes: { schedules: [task] } };
  expect(unpack(pack(data, server)).manifest.schedules).toEqual([task]);
  expect(() => pack({ ...data, contributes: { schedules: [{ ...task, feature: undefined }] } }, server)).toThrow("schedules.daily.feature");
  expect(() => pack({ ...data, features: { daily: { name: "日报", requires: ["scheduler", "models.chat"] } } }, server)).toThrow("daily.feature");
  expect(() => pack(data)).toThrow("入口");
  expect(() => pack({ ...data, capabilities: {} }, server)).toThrow("schedules");
  expect(() => pack({ ...manifest, capabilities: data.capabilities }, server)).toThrow("schedules");
  const files = unzipSync(pack(data, server));
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  delete raw.capabilities.scheduler;
  expect(() => unpack(zipSync({ ...files, "manifest.json": strToU8(JSON.stringify(raw)) }, { level: 0 }))).toThrow("schedules");
  for (const schedules of [[task, task], [{ ...task, cron: "* * * * * *" }], [{ ...task, cron: "70 2 * * *" }],
    [{ ...task, timeoutSeconds: 3601 }], Array.from({ length: 11 }, (_, i) => ({ ...task, key: "task" + i }))]) {
    expect(() => pack({ ...data, contributes: { schedules } }, server)).toThrow();
  }
});

test("pack CLI prints stable English errors across locales without printing rejected manifest values", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const cwd = await mkdtemp(join(tmpdir(), "sdk-diagnostic-"));
  try {
    await writeFile(join(cwd, "extension.ts"), "export default " + JSON.stringify({ ...manifest, name: "secret-marker", host: "^3" }));
    for (const lang of ["en_US.UTF-8", "zh-CN", "C"]) {
      const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../pack.ts"), cwd], { cwd, env: { LC_ALL: lang } });
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toBe("[SDK_VERSION_INCOMPATIBLE] The declared host contract version is incompatible.\n");
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
