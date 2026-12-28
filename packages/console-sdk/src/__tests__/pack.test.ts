import { expect, test } from "bun:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { type Extension, compileServices, defineExtension, entryScopes, maxBytes, mismatch, pack, unpack, z } from "../index";
import type { Activate, BackgroundClients, Clients, Handlers, ScheduleInvocation, TypedServices } from "../server";
import type { Register, WebHost } from "../web";

const base = { name: "品牌", key: "brand", version: "1.0.0" };
const manifest = { ...base, contributes: { appearance: { name: "ACME" } } };
const page = { ...base, contributes: { pages: [{ key: "settings", title: "Sample" }] } };
const server = 'throw Error("静态检查不能执行入口"); export function activate(){}';
const web = "export function register(){}";
const models = { chat: { name: "问答", purpose: "摘要", type: "chat" as const, stream: false } };
const storage = { docs: { permissions: ["read" as const] } };
const ask = defineExtension({ ...base, contributes: { operations: [
  { key: "ask", method: "POST", input: z.strictObject({ query: z.string().min(1), limit: z.int().min(1).optional() }),
    output: z.strictObject({ hits: z.array(z.strictObject({ label: z.enum(["a", "b"]).nullable() })).max(2) }) },
  { key: "progress", method: "POST", stream: true, output: z.strictObject({ step: z.number() }) },
] } });

test("模型能力按入口声明一次，独立于输出方式和文件空间", () => {
  const output = z.strictObject({ text: z.string() });
  const spec = defineExtension({
    key: "reports", name: "报表", version: "1.0.0",
    capabilities: { storage: { docs: { permissions: ["read", "write"] } } },
    contributes: {
      operations: [
        { key: "ask", method: "POST", models: true as const, output },
        { key: "live", method: "POST", stream: true, models: true as const, output },
        { key: "search", method: "POST", models: true as const, output },
        { key: "progress", method: "POST", stream: true, output },
        { key: "upload", method: "POST", storage: { space: "docs" }, transfers: true, output },
      ],
      schedules: [{ key: "daily", title: "日报", cron: "0 8 * * *", storage: { space: "docs" } }],
    },
  });
  const m = unpack(pack(spec, "export function activate(){}")).manifest;
  expect(m).not.toHaveProperty("features");
  expect(m.capabilities).not.toHaveProperty("models");
  expect(m.capabilities).not.toHaveProperty("scheduler");
  expect(m.operations[1]?.models).toBe(true);
  expect(m.operations[3]?.models).toBeUndefined();
  expect(m.schedules?.[0]?.storage).toEqual({ space: "docs" });
  const entries = entryScopes(m);
  expect(entries["operations.search"]).toEqual(["models"]);
  expect(entries["schedules.daily"]).toEqual(["storage.docs"]);
});

test("旧依赖、无代理的入口和无效别名均无法打包", () => {
  const op = ask.contributes.operations[0];
  const search = { contract: "docs.search", methods: { find: op } };
  const services = { consumes: { search } };
  const entry = { key: "report", title: "报表" };
  const resource = { ...entry, description: "查询", fields: {}, inputs: {}, protocol: 1, tool: "report" };
  const valid = { ...op, services: ["search"], models: true as const };
  for (const legacy of ["chat", "stream"]) {
    // @ts-expect-error 模型不再区分代理模式
    expect(() => pack({ ...base, contributes: { operations: [{ ...op, models: legacy }] } }, server)).toThrow();
  }
  for (const extra of [{ dependencies: { required: ["models.chat"] } }, { models: true as const }, { services: ["search"] }]) {
    for (const item of [{ pages: [{ ...entry, ...extra }] }, { slots: [{ ...entry, at: "header.actions" as const, ...extra }] },
      { resources: [{ ...resource, ...extra }] }]) {
      expect(() => pack({ ...base, services, contributes: { operations: [valid], ...item } }, server, "resources" in item ? undefined : web)).toThrow("manifest.json");
    }
  }
  for (const extra of [{ optional: true }, { access: "platform" }, { requires: [] }, { background: ["find"] }, { version: "1.0.0" }])
    expect(() => pack({ ...base, services: { consumes: { search: { ...search, ...extra } } }, contributes: { operations: [valid] } }, server)).toThrow("services.consumes");
  for (const extra of [{ services: ["unknown"] }, { services: ["search", "search"] }, { stream: true as const }, { dependencies: {} }])
    expect(() => pack({ ...base, services, contributes: { operations: [{ ...valid, ...extra }] } }, server)).toThrow();
  for (const old of [{ features: {} }, { capabilities: { models } }, { capabilities: { scheduler: { purpose: "任务" } } },
    { contributes: { operations: [{ ...op, feature: "ask" }] } }]) {
    const source = { ...ask, ...old } as Extension;
    expect(() => pack(source, server)).toThrow(expect.objectContaining({ code: "SDK_MANIFEST_INVALID" }));
  }
});

test("消费契约只声明签名，代理可能缺失且后台只获得开放的方法", () => {
  const lookup = { contract: "brand.search",
    methods: { find: ask.contributes.operations[0], list: ask.contributes.operations[0] } };
  const extension = defineExtension({ ...ask, contributes: { operations: [{ ...ask.contributes.operations[0], services: ["search"] }, ask.contributes.operations[1]] }, services: { consumes: { search: lookup } } });
  const { manifest } = unpack(pack(extension, server));
  expect(manifest.services?.consumes?.search).toEqual({ contract: "brand.search", methods: ["find", "list"] });
  const scoped = defineExtension({ ...extension, contributes: { operations: [...extension.contributes.operations,
    { key: "info", method: "GET", output: z.strictObject({}) }] } });
  type Operations = Handlers<typeof scoped>;
  type Search = Parameters<Operations["ask"]>[0]["services"]["search"];
  // @ts-expect-error 未声明查询依赖的入口不能假定自己也有搜索代理。
  type _Unavailable = Parameters<Operations["info"]>[0]["services"]["search"];
  const absentClient: Search = undefined;
  expect(absentClient).toBeUndefined();
  type Progress = Parameters<Handlers<typeof extension>["progress"]>[0];
  // @ts-expect-error 流式响应不能先获取受保护的服务结果再分块交付。
  type _StreamServices = Progress["services"];
  type Job = ScheduleInvocation<typeof extension>;
  const partial: Job["services"] = { search: { find: async () => ({ hits: [] }) } };
  const absent: BackgroundClients<typeof extension> = {};
  // @ts-expect-error 后台只获部分授权，不能按用户调用的完整必选代理使用。
  const required: Clients<typeof extension> = partial;
  expect(required.search?.list).toBeUndefined();
  expect(absent.search).toBeUndefined();
  const flags: { background?: string[] } = { background: ["find"] };
  const provider = defineExtension({ ...ask, services: { provides: { search: { ...lookup, ...flags } } } });
  type Handler = TypedServices<typeof provider>["search"]["find"];
  const _subject: Parameters<Handler>[0]["actor"] = { kind: "service", installationId: "jobs" };
  expect(unpack(pack(provider, server)).manifest.services?.provides?.search.background).toEqual(["find"]);
});
// 仅供 tsc 检查：动态声明仍可打包，但调用前必须按实际依赖、身份和授权收窄类型。
function _checkDynamicServices(requires: Array<"search">, dynamic: boolean,
  methods: Record<string, typeof ask.contributes.operations[0]>) {
  const method = ask.contributes.operations[0];
  const lookup = { contract: "source.search", methods: { find: method } };
  const extension = defineExtension({ ...base,
    contributes: { operations: [{ ...method, services: requires },
      { ...method, key: "dynamic", services: dynamic ? requires : ["search"] },
      { ...method, key: "full", services: ["search"] }] },
    services: { consumes: { search: lookup }, provides: {
      index: { contract: "brand.index", services: ["search"], methods, background: ["find"] },
    } },
  });
  type Operations = Handlers<typeof extension>;
  function _call({ services }: Parameters<Operations["full" | "dynamic" | "ask"]>[0]) {
    // @ts-expect-error 已声明的代理仍然需要判空。
    services.search.find({ query: "test" });
  }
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
  { key: "reset", method: "POST", output: z.strictObject({}) },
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

test("纯声明包确定性、旧包拒绝与归档完整性", () => {
  const bytes = pack(manifest);
  expect(bytes).toEqual(pack(manifest));
  expect(unpack(bytes).manifest.key).toBe("brand");
  expect(unpack(bytes).manifest).not.toHaveProperty("host");
  for (const host of ["2.0.0", "2.1.0", "^2.2.0", "*"]) {
    const legacy = { ...manifest, host };
    expect(() => pack(legacy)).toThrow(expect.objectContaining({ code: "SDK_ARCHIVE_FORMAT" }));
  }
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
  const help = 'throw Error("never run"); /* require(ignored) */ export function register(){return "require(example)"}';
  expect(unpack(pack(page, undefined, help)).web).toBe(help);
  const pages = page.contributes.pages;
  expect(() => pack({ ...page, contributes: { pages: [...pages, ...pages] } }, undefined, web)).toThrow("重复");
  expect(unpack(pack(ask, server)).manifest.operations[1].stream).toBe(true);
});

test("普通、流式和服务方法共用严格契约，包括嵌套、空值和上下界", () => {
  const source = { ...ask, services: { provides: { search: { contract: "brand.search", methods: { find: ask.contributes.operations[0] } } } } };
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
  const token = { type: "secret" as const, title: "密钥", default: "forbidden" };
  expect(() => pack({ ...manifest, config: { token } })).toThrow("config.token");
});

test("流式操作和模型限 POST，文件授权校验到空间", () => {
  const view = { ...ask.contributes.operations[0], models: true as const, method: "GET" as const };
  expect(() => pack({ ...base, contributes: { operations: [view] } }, server)).toThrow("POST");
  expect(() => pack({ ...manifest, capabilities: { storage } })).toThrow("服务端操作");
  for (const method of ["GET"] as const) {
    const op = { ...ask.contributes.operations[1], method };
    expect(() => pack({ ...base, contributes: { operations: [op] } }, server)).toThrow("POST");
  }
  const op = { ...ask.contributes.operations[0], storage: { space: "missing" } };
  expect(() => pack({ ...base, capabilities: { storage }, contributes: { operations: [op] } }, server)).toThrow("ask.storage");
});

test("普通操作须显式声明传输和存储空间才能签票", () => {
  const regular = unpack(pack(ask, server));
  expect(regular.manifest.operations[0].transfers).toBeUndefined();
  const operation = { ...ask.contributes.operations[0], transfers: true as const };
  expect(() => pack({ ...base, contributes: { operations: [operation] } }, server)).toThrow("ask.storage");
  const bundle = { ...base, capabilities: { storage },
    contributes: { operations: [{ ...operation, storage: { space: "docs" } }] } };
  expect(unpack(pack(bundle, server)).manifest.operations[0].transfers).toBe(true);
  // @ts-expect-error 已移除字符串绑定
  expect(() => pack({ ...bundle, contributes: { operations: [{ ...operation, storage: "docs" }] } }, server)).toThrow();
  // @ts-expect-error 文件空间不再声明用途
  expect(() => pack({ ...bundle, capabilities: { storage: { docs: { ...storage.docs, purpose: "旧用途" } } } }, server)).toThrow();
});

// 显式标注数组类型会拓宽资源键，处理器仍须拿到同一个只读空间接口。
const resources: NonNullable<Extension["contributes"]["resources"]> = [
  { key: "search", title: "目录", protocol: 1, fields: {}, inputs: { name: "名称" },
    tool: "search", description: "查询文件", storage: { space: "docs", readAll: true } },
];
const catalog = defineExtension({ ...base, capabilities: { storage }, contributes: { resources } });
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
} });

test("只读空间要求明确可读授权，拒绝单文件和混合声明", () => {
  const [search] = catalog.contributes.resources;
  expect(unpack(pack(catalog, server)).manifest.resources[0].storage).toEqual(search.storage);
  expect(() => pack({ ...catalog, capabilities: { storage: { docs: { permissions: ["write"] } } } }, server))
    .toThrow("search.storage");
  const other = { ...search, storage: { space: "other", readAll: true as const } };
  expect(() => pack({ ...catalog, contributes: { resources: [other] } }, server)).toThrow("search.storage");
  const files = unzipSync(pack(catalog, server));
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  const legacy = { space: "docs", pathField: "path" };
  for (const binding of [{ space: "docs" }, { space: "docs", readAll: false }, legacy, { ...legacy, readAll: true }]) {
    raw.resources[0].storage = binding;
    const bytes = zipSync({ ...files, "manifest.json": strToU8(JSON.stringify(raw)) }, { level: 0 });
    if ("pathField" in binding) expect(() => unpack(bytes)).toThrow(expect.objectContaining({ code: "SDK_ARCHIVE_FORMAT" }));
    else expect(() => unpack(bytes)).toThrow("resources.0.storage");
  }
});

test("文件空间不重复声明，可选空间仍须存在", () => {
  const storage = { docs: { permissions: ["read" as const] } };
  const view = { key: "view", method: "GET" as const, storage: { space: "docs", optional: true as const }, output: z.strictObject({}) };
  const spec = { ...base, capabilities: { storage }, contributes: { operations: [view] } };
  expect(entryScopes(unpack(pack(spec, server)).manifest)["operations.view"]).toEqual(["storage.docs"]);
  expect(() => pack({ ...spec, capabilities: { storage: {} } }, server)).toThrow("view.storage");
});

test("任务可独立申请模型和存储，拒绝缺失声明、秒级计划、重名及越界声明", () => {
  const task = { key: "daily", title: "日报", models: true as const, cron: "0 8 * * 1-5", storage: { space: "docs" } };
  const data = { ...base, capabilities: { storage }, contributes: { schedules: [task] } };
  expect(unpack(pack(data, server)).manifest.schedules).toEqual([task]);
  expect(() => pack(data)).toThrow("入口");
  expect(() => pack({ ...data, capabilities: {} }, server)).toThrow("daily.storage");
  expect(() => pack({ ...manifest, capabilities: data.capabilities }, server)).toThrow("文件");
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
      expect(result.stderr.toString()).toBe("[SDK_ARCHIVE_FORMAT] Rebuild the archive with the SDK.\n");
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("内置登记与打包均要求方法输入输出为严格对象，只有省略输入才能默认空对象", () => {
  const output = z.strictObject({});
  for (const method of [{ output: z.string() }, { input: z.array(z.string()), output }, { input: null, output }]) {
    const services = { provides: { echo: { contract: "brand.echo", methods: { say: method } } } } as unknown as Extension["services"];
    const error = expect.objectContaining({ code: "SDK_MANIFEST_INVALID" });
    expect(() => compileServices(services)).toThrow(error);
    expect(() => pack({ ...base, contributes: {}, services }, server)).toThrow(error);
  }
  const empty = compileServices({ provides: { echo: { contract: "brand.echo", methods: { say: { output } } } } });
  expect(empty.signatures.echo.say.input).toEqual(empty.signatures.echo.say.output);
});

test("构建和外部归档均拒绝带字段的 GET，上传不能用同数量错键替代声明", () => {
  const op = ask.contributes.operations[0];
  const error = expect.objectContaining({ code: "SDK_GET_INPUT" });
  expect(() => pack({ ...base, contributes: { operations: [{ ...op, method: "GET" }] } }, server)).toThrow(error);
  const files = unzipSync(pack(ask, server));
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  raw.operations[0].method = "GET";
  const replace = (name: string, data: unknown) => unpack(zipSync({ ...files, [name]: strToU8(JSON.stringify(data)) }, { level: 0 }));
  expect(() => replace("manifest.json", raw)).toThrow(error);
  const contracts = JSON.parse(new TextDecoder().decode(files["contracts.json"]));
  contracts.operations.other = contracts.operations.ask;
  delete contracts.operations.ask;
  expect(() => replace("contracts.json", contracts)).toThrow("operations.ask");
});

test("仅由提供方使用的服务别名也参与引用检查", () => {
  const methods = { lookup: ask.contributes.operations[0] };
  function build(aliases?: string[], contract = "external.lookup") {
    const services = {
      provides: { index: { contract: "brand.index", methods, services: aliases } },
      consumes: { upstream: { contract, methods } },
    };
    return unpack(pack({ ...base, contributes: {}, services }, server));
  }
  expect(build(["upstream"]).manifest.services?.provides?.index.services).toEqual(["upstream"]);
  expect(() => build(["unknown"])).toThrow("services.provides.index.services");
  expect(() => build()).toThrow("services.consumes.upstream");
  expect(() => build(["upstream"], "brand.index")).toThrow("服务不能调用自身");
});

test("资源表单数量和文案在构建与上传时一致检查，保留合法描述原文", () => {
  const fields = Object.fromEntries(Array.from({ length: 16 }, (_, i) => ["field" + i, "标题"]));
  const resource = { key: "report", title: "报表", description: " 报表查询 ", tool: "query", protocol: 1, fields, inputs: fields };
  const build = (extra: object) => pack({ ...base, contributes: { resources: [{ ...resource, ...extra }] } }, server);
  const bytes = build({});
  expect(unpack(bytes).manifest.resources[0]).toEqual(resource);
  const files = unzipSync(bytes);
  const raw = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  const tooMany = { ...fields, last: "末项" };
  for (const extra of [{ fields: tooMany }, { inputs: tooMany }, { title: "报\n表" }, { description: "  " },
    { description: "a\0b" }, { inputs: { q: "a\tb" } }, { fields: { name: "a\rb" } }]) {
    const error = expect.objectContaining({ code: "SDK_TOOL_INVALID" });
    expect(() => build(extra)).toThrow(error);
    raw.resources = [{ ...resource, ...extra }];
    const changed = zipSync({ ...files, "manifest.json": strToU8(JSON.stringify(raw)) }, { level: 0 });
    expect(() => unpack(changed)).toThrow(error);
  }
  expect(() => build({ inputs: { "bad-key": "非法" } })).toThrow(expect.objectContaining({ code: "SDK_MANIFEST_INVALID" }));
});

test("旧 PUT 操作由当前清单拒绝，不进入专用权限分支", () => {
  const legacy = { ...ask.contributes.operations[0], method: "PUT" as const };
  expect(() => pack({ ...base, contributes: {
    // @ts-expect-error PUT 配置入口已移除
    operations: [legacy],
  } }, server)).toThrow(expect.objectContaining({ code: "SDK_MANIFEST_INVALID" }));
});
