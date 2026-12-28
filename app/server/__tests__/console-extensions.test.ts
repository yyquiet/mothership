import { buildExtension } from "@mothership/console-sdk/build";
import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { createConsoleExtensions, exposeServices, modelInstallations, recordModelChange, type BuiltinServices } from "@mothership/console-extensions";
import { createAgentsModule } from "@mothership/agents";
import { createExtensionResourcesModule } from "@mothership/extension-resources";
import { createSystemPublications } from "@mothership/publications";
import { createModelsModule } from "@mothership/models";
import { createScheduler } from "@mothership/scheduler";
import type { Overview } from "@mothership/scheduler/contracts";
import { extensionBudget, gatewayModel } from "../../../packages/models/db/schema";
import { artifact, extensionEvent, extensionFile, installation } from "../../../packages/console-extensions/db/schema";
import { pack, unpack, z, defineExtension } from "@mothership/console-sdk";
import { createS3ObjectStore, ObjectStoreError, type ObjectStore } from "@mothership/oss";
import type { Permissions } from "@mothership/authorization";
import { readGrants, replaceGrants } from "@mothership/authorization/acl";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";
import type { CatalogItem } from "@mothership/console-extensions/contracts";
import type { ExtensionOption, ExtensionQuota, GatewayModel } from "@mothership/models/contracts";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const origin = "http://localhost";
const base = "/api/console-extensions";
const examples = new URL("../../../examples/console-extensions/", import.meta.url);
async function example(folder: string, version = "1.0.0", override?: string) {
  const file = (name: string) => Bun.file(new URL(folder + "/" + name, examples));
  const manifest = (await import(new URL(folder + "/extension.ts", examples).href)).default;
  return pack(
    { ...manifest, version },
    override ?? (await file("server.mjs").text()),
    (await file("web.mjs").exists()) ? await file("web.mjs").text() : undefined,
  );
}

function archiveStore(objects: Map<string, Uint8Array>): ObjectStore {
  return {
    async put(key, bytes, options) {
      objects.set(key, bytes as Uint8Array);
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

async function packageHost(services: BuiltinServices[] = []) {
  const { client } = openDatabase(url!);

  const isolated = await temporaryDatabase(url!, client).catch(async error => {
    await client.end();
    throw error;
  });
  async function disposeDatabase() {
    try { await isolated[Symbol.asyncDispose](); } finally { await client.end(); }
  }
  const objects = new Map<string, Uint8Array>();
  const objectStore = archiveStore(objects);
  const permissions: Permissions = {
    "extension.read": "all",
    "extension.manage": "all",
    "extension.configure": "all",
    "knowledge.read": "all",
  };
  const session = { loggedIn: true, account: "owner", teamAdmin: true };
  const team = crypto.randomUUID();
  const identity = {
    actor: async () =>
      session.loggedIn ? { userId: session.account, name: "Admin", email: "user@example.test", platformAdmin: false, permissions: { ...permissions } } : null,
    membership: async (organizationId: string) => organizationId === team && session.account === "owner" ? {
      organizationId, id: "member", generation: "one", permissions: session.teamAdmin ? { "organizationExtension.manage": "organization" as const } : {} as Permissions,
    } : null,
  };
  const deps = { db: isolated.db, secret: crypto.randomUUID(), identity, origin, objectStore };
  async function boot(safe = false, models?: Parameters<typeof createConsoleExtensions>[0]["models"],
    protocols?: Parameters<typeof createConsoleExtensions>[0]["protocols"]) {
    const dependencies: Parameters<typeof createConsoleExtensions>[0] = { ...deps, services, safe, models, protocols };
    const ext = createConsoleExtensions(dependencies);
    try { await ext.start(); } catch (error) {
      await ext.close();
      throw error;
    }
    const app = createApp(ext.plugin);
    const call = async (path: string, method = "GET", input?: unknown, headers: Record<string, string> = {}) => {
      const raw = input instanceof FormData;
      const response = await app.handle(
        new Request(origin + path, {
          method,
          headers: { origin, ...(raw ? {} : { "content-type": "application/json" }), ...headers },
          body: raw ? input : JSON.stringify(input),
        }),
      );
      const text = await response.text();
      const json = response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : {};
      if (json.error) expect(json.requestId).toBe(response.headers.get("X-Request-Id"));
      return { text, status: response.status, data: json.data, error: json.error, trace: response.headers.get("X-Request-Id") };
    };
    return { ...ext, call, dependencies, handle: app.handle };
  }
  // 初始化未成功时，调用方还没有拿到可释放的夹具。
  let host = await boot().catch(async error => {
    await disposeDatabase();
    throw error;
  });

  async function upload(bytes: Uint8Array, revision = 0, confirm = true) {
    const form = new FormData();
    form.set("file", new File([Buffer.from(bytes)], "extension.zip"));
    const preview = await host.call(base + "/packages", "POST", form);
    if (!confirm || preview.status !== 200) return preview;
    form.set("digest", preview.data.digest);
    form.set("revision", String(revision));
    return host.call(base + "/packages", "POST", form);
  }
  const catalog = () => host.call(base + "/catalog");
  return { db: isolated.db, objects, objectStore, permissions, session, team, identity, boot, upload, catalog,
    get host() { return host; }, set host(next) { host = next; },
    async [Symbol.asyncDispose]() {
      try { await host.close(); } finally { await disposeDatabase(); }
    },
  };
}

test.skipIf(!url)("唯一服务自动连接，历史绑定不能控制新路由，管理接口已删除", async () => {
  await using f = await packageHost();
  const installed = await f.upload(await buildExtension(new URL("greeting/", examples).pathname));
  expect(installed.status).toBe(200);
  const { id } = (await f.upload(await buildExtension(new URL("greeting-client/", examples).pathname))).data;
  const oldPolicy = { [id + "/greeting/greeting.format"]: { provider: "missing" } };
  await f.db.execute(sql`insert into console_extension_service_policy (revision, policy) values (9, ${JSON.stringify(oldPolicy)}::jsonb)`);
  await f.host.close();
  f.host = await f.boot();
  const row = (await f.host.call(base)).data.items.find((r: { id: string }) => r.id === id);
  expect(row.services).toEqual([{ alias: "greeting", contract: "greeting.format", provider: "greeting" }]);
  const result = await f.host.call(`/api/v1/extensions/${id}/operations/preview`, "POST", { text: "hi" },
    { "X-Mothership-Generation": row.generation });
  expect(result.data).toEqual({ text: "hi · owner" });
  for (const method of ["GET", "PUT"]) expect((await f.host.call(base + "/service-bindings", method)).status).toBe(404);
});

test.skipIf(!url)("便签独立读写，问候服务缺失、运行中停用和重启恢复时由插件处理", async () => {
  await using f = await packageHost();
  const { formatContract } = await import("../../../examples/console-extensions/greeting/extension");
  const output = z.strictObject({ text: z.string() });
  const notes = pack({ key: "notes", name: "便签", version: "1.0.0",
    capabilities: { storage: { notes: { permissions: ["read", "write"] } } },
    services: { consumes: { greeting: formatContract } },
    contributes: {
      pages: [{ key: "notes", title: "便签" }],
      operations: [
        { key: "read", method: "GET", storage: { space: "notes" }, output },
        { key: "save", method: "POST", storage: { space: "notes" }, input: output, output },
        { key: "hello", method: "POST", services: ["greeting"], output },
      ],
    },
  }, `export function activate(){return {handlers:{
    read:async({services,storage})=>({text:services.greeting?"unexpected":await storage.read("note")}),
    save:async({storage,input})=>{await storage.write("note",input.text);return input},
    hello:({services})=>services.greeting?.render({text:"hi"}) ?? {text:"offline"},
  }}}`, "export function register(){}");
  expect((await f.upload(notes)).status).toBe(200);
  async function restart() { await f.host.close(); f.host = await f.boot(); }
  async function check(text: string, message: string) {
    const [item] = (await f.catalog()).data;
    expect(item.pages[0].key).toBe("notes");
    const call = async (key: string, input?: object) => (await f.host.call("/api/v1/extensions/" + item.id + "/operations/" + key,
      input ? "POST" : "GET", input, { "X-Mothership-Generation": item.generation })).data;
    expect(await call("save", { text })).toEqual({ text });
    expect(await call("hello", {})).toEqual({ text: message });
    expect(await call("read")).toEqual({ text });
  }
  await restart();
  await check("one", "offline");
  const greeting = await buildExtension(new URL("greeting/", examples).pathname);
  expect((await f.upload(greeting)).status).toBe(200);
  await restart();
  await check("two", "hi · owner");
  const digest = (await f.host.call(base)).data.items.find((i: { key: string }) => i.key === "greeting").running;
  expect((await f.host.call(base + "/greeting/selection", "PUT", { digest: null, revision: 1 })).status).toBe(200);
  await check("three", "offline");
  expect((await f.host.call(base + "/greeting/selection", "PUT", { digest, revision: 2 })).status).toBe(200);
  await restart();
  await check("four", "hi · owner");
});

test.skipIf(!url)("提供方失联后，不使用服务的任务仍可手动与自动运行且拿不到代理", async () => {
  await using f = await packageHost();
  const output = z.strictObject({});
  const contract = { contract: "source.read", methods: { read: { output } } };
  const source = await f.upload(pack({ key: "source", name: "来源", version: "1.0.0",
    contributes: { operations: [{ key: "exit", method: "GET", output }] }, services: { provides: { reports: contract } } },
    `export function activate(){return {handlers:{exit(){process.exit(2)}},services:{reports:{read:()=>({})}}}}`));
  const consumer = await f.upload(pack({ key: "daily", name: "日报", version: "1.0.0",
    services: { consumes: { reports: contract } },
    contributes: { operations: [{ key: "read", method: "GET", services: ["reports"], output }],
      schedules: [{ key: "clean", title: "清理", cron: "0 8 * * *" }] } },
    `export function activate(){return {handlers:{read:({services})=>services.reports.read({})},schedules:{clean({services}){if(services.reports) throw Error('unexpected proxy')}}}}`));
  await f.host.close();
  f.host = await f.boot();
  Object.assign(f.permissions, { "scheduler.read": "all", "scheduler.run": "all" });
  const scheduler = createScheduler({ db: f.db, identity: f.identity, enabled: true, origin });
  await using stop = { [Symbol.asyncDispose]: scheduler.close };
  await scheduler.start(await f.host.schedules());
  const app = createApp(scheduler.plugin);
  const get = async (path: string) => (await (await app.handle(new Request(origin + "/api/scheduler/" + path))).json()).data;
  const overview = async (): Promise<Overview> => get("tasks");
  const [task] = (await overview()).tasks;
  // 让真实 Worker 退出，再撤销其代次，防止退避重启干扰断言。
  const { id } = source.data;
  const { generation } = (await f.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
  const exit = await f.host.call(`/api/v1/extensions/${id}/operations/exit`, "GET", undefined, { "X-Mothership-Generation": generation });
  expect(exit.error.code).toBe("EXTENSION_WORKER_UNAVAILABLE");
  await f.db.update(installation).set({ generation: null }).where(sql`${installation.id} = ${id}`);
  const manual = await app.handle(new Request(`${origin}/api/scheduler/tasks/${task.id}/run`, { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ revision: task.revision }) }));
  expect(manual.status).toBe(200);
  while ((await overview()).tasks[0].active) continue;
  await scheduler.tick(Date.parse(task.next!));
  while ((await overview()).tasks[0].active) continue;
  const runs = await get("runs");
  expect(runs.map((run: { status: string }) => run.status)).toEqual(["success", "success"]);
  const events = (await f.host.call(`${base}/${consumer.data.id}/events?action=denied&entry=schedules.clean`)).data.items;
  expect(events).toHaveLength(0);
});

test.skipIf(!url)("服务缺失时资源与关联页面仍按真实权限显示", async () => {
  await using fixture = await packageHost();
  fixture.permissions["extensionResource.read"] = "all";
  const manifest = (await import("../../../examples/console-extensions/enterprise/extension")).default;
  const read = { output: z.strictObject({}) };
  const resourceOnly = { ...manifest,
    services: { consumes: { search: { contract: "docs.read", methods: { read } } } },
    contributes: { pages: [{ key: "templates", title: "模板" }, { key: "home", title: "首页" }],
      resources: [{ ...manifest.contributes.resources[0], pageKey: "templates" }] },
  };
  const web = "export function register(){}";
  expect(() => pack(resourceOnly, "export function activate(){}", web)).toThrow("请将消费服务关联到调用入口");
  const bytes = pack({ ...resourceOnly, contributes: { ...resourceOnly.contributes,
    operations: [{ key: "search", method: "GET", services: ["search"], ...read }] } },
    `export function activate(){return {handlers:{search:({services})=>services.search.read({})},
      resources:{report:({definition})=>definition.template}}}`, web);
  expect((await fixture.upload(bytes)).status).toBe(200);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  expect(await fixture.host.registry(undefined, (await fixture.identity.actor())!)).toHaveLength(1);
  const [item] = (await fixture.catalog()).data as CatalogItem[];
  expect(item.pages.map(page => page.key)).toEqual(["templates", "home"]);
  delete fixture.permissions["extensionResource.read"];
  expect((await fixture.catalog()).data[0].pages).toMatchObject([{ key: "home" }]);
});

test.skipIf(!url)("无关服务停用后表单和固定版本 MCP 仍然可用，伪造固定版本仍被拒绝", async () => {
  await using f = await packageHost();
  const { db } = f;
  const { identity, cookie, request, scope, signInMember } = await enterpriseFixture(db);
  const member = await identity.actor(new Headers({ cookie: await signInMember() }));
  const output = z.strictObject({});
  const source = { contract: "source.read", methods: { read: { output } } };
  expect((await f.upload(pack({ key: "source", name: "来源", version: "1.0.0", contributes: {},
    services: { provides: { source } } }, `export function activate(){return {services:{source:{read:()=>({})}}}}`))).status).toBe(200);
  const consumer = await f.upload(pack({ key: "reports", name: "报表", version: "1.0.0",
    services: { consumes: { source } },
    contributes: { operations: [{ key: "read", method: "GET", services: ["source"], output },
      { key: "count", method: "GET", output: z.strictObject({ calls: z.number() }) }],
      resources: [{ key: "report", title: "报表", tool: "generate", protocol: 1, description: "生成", fields: {}, inputs: {} }] },
  }, `export function activate(){let calls=0;return {handlers:{read:({services})=>services.source.read({}),count:()=>({calls})},
    resources:{report:()=>String(++calls)}}}`));
  await f.host.close();
  f.host = await f.boot();
  const [type] = await f.host.registry();
  const { generation, installationId } = type;
  expect(installationId).toBe(consumer.data.id);
  const resources = createExtensionResourcesModule({ db, identity, registry: f.host.registry,
    access: async req => req.headers.get("Authorization") === "Bearer fixture" ? scope : null,
    authorizeAgent: (...args): Promise<boolean> => agents.canUseExtensionResource(...args) });
  const agents = createAgentsModule({ db, identity, extensionResources: resources,
    skills: createSystemPublications<object>({ db, identity, kind: "skill" }),
    mcp: createSystemPublications<object>({ db, identity, kind: "mcp" }) });
  const app = createApp(identity.plugin, agents.plugin, resources.plugin);
  async function publish(path: string, definition: object) {
    const api = async (url: string, body?: object, method?: string) => {
      const result = await request(app, url, { cookie, body, method });
      expect(result.ok, await result.clone().text()).toBe(true);
      return (await result.json()).data;
    };
    const { id, revision } = await api(path, { name: "报表", key: crypto.randomUUID(), definition });
    const version = await api(`${path}/${id}/publish`, { revision });
    await api(`${path}/${id}/organizations`, { revision: (await api(`${path}/${id}`)).revision,
      organizationIds: [], userIds: [member!.userId] }, "PATCH");
    return version;
  }
  const version = await publish("/api/extension-resources", { type: "reports.report", generation, installationId, values: {} });
  const agent = await publish("/api/agents", { description: "报表", instructions: "生成", extensionResources: [version.resourceId] });
  const rpc = (method: string, pin = agent.id) => request(app, `/api/v1/runtime/extension-resources/${version.id}`, {
    bearer: "fixture", headers: { Accept: "application/json, text/event-stream", "X-Mothership-Agent-Version": pin, "X-Request-Id": "untrusted" },
    body: { jsonrpc: "2.0", id: 1, method, params: method === "tools/call" ? { name: "generate", arguments: {} } : {} },
  });
  expect((await (await rpc("tools/call")).json()).result.content[0].text).toBe("1");
  expect((await f.host.call(base + "/source/selection", "PUT", { digest: null, revision: 1 })).status).toBe(200);
  expect(await resources.current(scope)).toHaveLength(1);
  expect(await agents.roster(scope)).toHaveLength(1);
  expect(await resources.run(scope, version.resourceId, version.id, {}, AbortSignal.timeout(2000), crypto.randomUUID())).toEqual({ text: "2" });
  expect((await rpc("tools/list")).status).toBe(200);
  expect((await rpc("tools/call", crypto.randomUUID())).status).toBe(403);
  expect((await (await rpc("tools/call")).json()).result.content[0].text).toBe("3");
  const count = await f.host.call(`/api/v1/extensions/${installationId}/operations/count`, "GET", undefined,
    { "X-Mothership-Generation": generation });
  expect(count.data.calls).toBe(3);
}, 15000);

test.skipIf(!url)("旧版升级后缺少提供方，管理端保留诊断，插件自行处理缺失的代理", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const state = async () => (await fixture.host.call(base)).data.items[0];
  const guide = { key: "guide", name: "文档" };
  const pages = [{ key: "home", title: "浏览" }];
  const web = "export function register(){}";
  const search = { output: z.strictObject({ found: z.boolean() }) };
  const upgrade = pack({ ...guide, version: "2.0.0",
    services: { consumes: { search: { contract: "docs.search", methods: { search } } } },
    contributes: { pages, operations: [{ key: "search", services: ["search"], method: "GET", ...search }] },
  }, `export function activate(){return {handlers:{search:({services})=>services.search?.search({}) ?? {found:false}}}}`, web);
  expect((await fixture.upload(pack({ ...guide, version: "1.0.0", contributes: { pages } }, undefined, web))).status).toBe(200);
  await restart();
  const { revision } = await state();
  expect((await fixture.upload(upgrade, revision)).status).toBe(200);
  await restart();
  const { id, generation, services } = await state();
  expect(services).toMatchObject([{ contract: "docs.search", diagnostic: { params: { reason: "MISSING" } } }]);
  expect((await fixture.host.call("/api/v1/extensions/" + id + "/operations/search", "GET", undefined,
    { "X-Mothership-Generation": generation })).data).toEqual({ found: false });
  expect((await fixture.catalog()).data[0].pages[0].key).toBe("home");
});

for (const fault of ["missing", "activation"] as const) {
  test.skipIf(!url)(`冷启动 ${fault} 连续失败不混用历史包，显式回退重新校验权限`, async () => {
    await using fixture = await packageHost();
    const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
    const read = { output: z.strictObject({ value: z.string() }) };
    const docs = { contract: "docs.read", methods: { read } };
    const reader = (key: string, upgrade = false) => pack({ key, name: key, version: upgrade ? "2.0.0" : "1.0.0",
      contributes: { operations: [{ key: "read", services: upgrade ? ["docs"] : undefined, method: "GET", requires: ["knowledge.read"], ...read }] },
      services: upgrade ? { consumes: { docs } } : undefined,
    }, upgrade && fault === "activation" ? "export function activate(){throw Error('failed')}" :
      `export function activate(){return {handlers:{read:()=>({value:'${upgrade ? "new" : "original"}'})}}}`);
    const provider = (upgrade: boolean) => pack({ key: "docs", name: "文档", version: upgrade ? "2.0.0" : "1.0.0",
      contributes: {}, services: { provides: { docs } } }, upgrade ? "export function activate(){throw Error('failed')}" :
        "export function activate(){return {services:{docs:{read:()=>({value:'ok'})}}}}");
    const status = async (key: string) => (await fixture.host.call(base)).data.items.find((item: { key: string }) => item.key === key);
    const call = async (key: string) => {
      const { id, generation } = await status(key);
      return fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined, { "X-Mothership-Generation": generation });
    };
    for (const key of ["reader", "independent"]) expect((await fixture.upload(reader(key))).status).toBe(200);
    expect((await fixture.upload(provider(false))).status).toBe(200);
    await restart();
    const v1 = await status("reader");
    expect((await fixture.upload(reader("reader", true), 1)).status).toBe(200);
    expect((await call("reader")).data.value).toBe("original");
    // 确认时依赖可用，重启前提供方归档丢失，不能自动切回旧版。
    if (fault === "missing") fixture.objects.delete(`console-extensions/${(await status("docs")).desired}.zip`);
    for (let i = 0; i < 2; i++) {
      await restart();
      if (fault === "missing") {
        expect((await call("reader")).data.value).toBe("new");
        expect((await status("reader")).services[0].diagnostic.params.reason).toBe("MISSING");
      } else expect(await status("reader")).toMatchObject({ running: null, generation: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
      expect((await call("independent")).data.value).toBe("original");
    }
    if (fault === "activation") {
      expect((await fixture.upload(provider(true), 1)).status).toBe(200);
      await restart();
      expect(await status("docs")).toMatchObject({ running: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
      expect(await status("reader")).toMatchObject({ running: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
      expect((await call("independent")).data.value).toBe("original");
    }
    delete fixture.permissions["knowledge.read"];
    expect((await fixture.host.call(base + "/reader/selection", "PUT", { digest: v1.running, revision: 2 })).status).toBe(200);
    await restart();
    expect((await status("reader")).running).toBe(v1.running);
    expect((await status("reader")).generation).not.toBe(v1.generation);
    expect((await call("reader")).status).toBe(403);
    fixture.permissions["knowledge.read"] = "all";
    expect((await call("reader")).data.value).toBe("original");
  }, 15000);
}

test.skipIf(!url)("组织或个人配置损坏时拒绝回退，修复后可重试，显式停用后不再恢复", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const state = async () => (await fixture.host.call(base)).data.items[0];
  const packageFor = (version: string) => pack({ key: "reader", version, name: "阅读",
    contributes: { pages: [{ key: "home", title: "阅读设置", access: "authenticated" }] },
    config: { team: { type: "string", title: "组织", scope: "organization" }, personal: { type: "string", title: "个人", scope: "user" } },
    services: { provides: { docs: { contract: "reader.docs", methods: { get: { output: z.strictObject({}) } } } } },
  }, version === "1.0.0" ? `export function activate(){return {services:{docs:{get:()=>({})}}}}` : `export function activate(){throw Error()}`,
  `export function register(){}`);
  expect((await fixture.upload(packageFor("1.0.0"))).status).toBe(200);
  await restart();
  const { id, generation, running } = await state();
  for (const [scope, key] of [["organization?organizationId=" + fixture.team, "team"], ["user", "personal"]]) {
    expect((await fixture.host.call(`/api/v1/extensions/${id}/configurations/${scope}`, "PUT",
      { revision: 0, values: { [key]: "private" } }, { "X-Mothership-Generation": generation })).status).toBe(200);
  }
  expect((await fixture.upload(packageFor("2.0.0"), 1)).status).toBe(200);
  const { desired } = await state();
  for (const scope of ["organization", "user"]) {
    const [saved] = await fixture.db.execute(sql`select sealed from console_extension_config where installation_id=${id} and scope=${scope}`);
    await fixture.db.execute(sql`update console_extension_config set sealed='damaged' where installation_id=${id} and scope=${scope}`);
    await restart();
    expect(await state()).toMatchObject({ desired, running: null, generation: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
    expect((await fixture.host.call(`${base}/reader/selection`, "PUT", { revision: 2, digest: running })).status).toBe(409);
    await fixture.db.execute(sql`update console_extension_config set sealed=${saved!.sealed} where installation_id=${id} and scope=${scope}`);
  }
  const select = (revision: number, digest: string | null) => fixture.host.call(`${base}/reader/selection`, "PUT", { revision, digest });
  expect((await select(2, running)).status).toBe(200);
  await restart();
  expect(await state()).toMatchObject({ running, failure: null });
  expect((await select(3, null)).status).toBe(200);
  await restart();
  expect((await select(4, desired)).status).toBe(200);
  await restart();
  expect(await state()).toMatchObject({ generation: null, running: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
}, 15000);

test.skipIf(!url)("目录不预测服务，实际 RPC 拒绝九跳且不影响八跳调用", async () => {
  await using f = await packageHost();
  const read = { output: z.strictObject({ value: z.string() }) };
  const service = (n: number) => ({ contract: `step${n}.read`, methods: { read } });
  for (let i = 9; i > 0; i--) {
    const result = await f.upload(pack({ key: `step${i}`, name: `服务${i}`, version: "1.0.0", contributes: {},
      services: { provides: { step: { ...service(i), services: i === 9 ? undefined : ["next"] } }, consumes: i === 9 ? undefined : { next: service(i + 1) } } },
      `export function activate(){return {services:{step:{read:({services})=>${i === 9 ? "({value:'end'})" : "services.next.read({})"}}}}}`));
    expect(result.status).toBe(200);
  }
  const { id } = (await f.upload(pack({ key: "reader", name: "查询", version: "1.0.0",
    services: { consumes: { long: service(1), short: service(2) } }, contributes: {
      pages: [{ key: "home", title: "查询" }], operations: ["long", "short"].map(key => ({ key, method: "GET" as const, services: [key], ...read })),
    } }, `export function activate(){return {handlers:{long:({services})=>services.long.read({}),short:({services})=>services.short.read({})}}}`,
    "export function register(){}"))).data;
  await f.host.close();
  f.host = await f.boot();
  const [entry] = (await f.catalog()).data as CatalogItem[];
  expect(entry).not.toHaveProperty("entryStates");
  const call = (key: string) => f.host.call(`/api/v1/extensions/${id}/operations/${key}`, "GET", undefined,
    { "X-Mothership-Generation": entry.generation });
  expect((await call("long")).error.code).toBe("EXTENSION_SERVICE_CYCLE");
  expect((await call("short")).data).toEqual({ value: "end" });
}, 15000);

test.skipIf(!url)("计划取消后，跨 Worker 调用的内置服务尚未结束时不释放任务槽", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const output = z.strictObject({});
  const wait = { contract: "mothership.barrier", methods: { wait: { output } } };
  const relay = { ...wait, contract: "relay.wait" };
  const gate = exposeServices("barrier", { provides: { gate: { ...wait, background: ["wait"] } } }, {
    gate: { async wait() { entered.resolve(); await release.promise; return {}; } },
  }, actor => actor === null);
  await using fixture = await packageHost([gate]);
  expect((await fixture.upload(pack({ key: "relay", version: "1.0.0", name: "转发", contributes: {},
    services: { provides: { relay: { ...relay, services: ["gate"], background: ["wait"] } }, consumes: { gate: wait } } },
  `export function activate(){return {services:{relay:{wait:({services})=>services.gate.wait({})}}}}`))).status).toBe(200);
  const job = pack({ key: "jobs", name: "任务", version: "1.0.0", services: { consumes: { relay } },
    contributes: {
      schedules: [{ key: "daily", services: ["relay"], cron: "0 8 * * *", title: "每日" }],
      operations: [{ key: "status", method: "GET", output: z.strictObject({ stopped: z.boolean() }) }],
    } }, `export function activate(){const stopped=Promise.withResolvers();return {handlers:{status:()=>stopped.promise},schedules:{
      async daily({services}){try{await services.relay.wait({})}finally{stopped.resolve({stopped:true})}}
    }}}`);
  const { id } = (await fixture.upload(job)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
  const controller = new AbortController();
  let settled = false;
  const result = Promise.resolve((await fixture.host.schedules())[0].tasks[0].execute({ signal: controller.signal,
    trigger: "scheduled", scheduledAt: new Date().toISOString(), runId: crypto.randomUUID() })).finally(() => { settled = true; });
  try {
    await Promise.race([entered.promise, result.then(() => { throw Error("任务未进入下游服务"); })]);
    controller.abort();
    const status = await fixture.host.call(`/api/v1/extensions/${id}/operations/status`, "GET", undefined, { "X-Mothership-Generation": generation });
    expect(status.data).toEqual({ stopped: true });
    expect(settled).toBe(false);
  } finally { release.resolve(); }
  await expect(result).rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" });
});

test.skipIf(!url)("组织 RPC 不能指定其他组织、绕过方法权限或交付旧代次结果", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const gate = { contract: "mothership.gate", methods: { wait: { output: z.strictObject({}) } } };
  const blocker = exposeServices("gate", { provides: { gate: { ...gate, access: "organization" } } }, {
    gate: { async wait() { entered.resolve(); await release.promise; return {}; } },
  }, actor => !!actor?.member);
  const lookup = { contract: "org.lookup", methods: { read: {
    input: z.strictObject({ organizationId: z.string() }), output: z.strictObject({ id: z.string() }),
  } } };
  const caller = exposeServices("audit", { consumes: { lookup } }, {}, () => false);
  await using fixture = await packageHost([caller, blocker]);
  const bytes = pack({ key: "org", name: "组织", version: "1.0.0", contributes: {},
    services: { consumes: { gate }, provides: { org: { ...lookup, services: ["gate"], access: "organizationAdmin" } } },
  }, `export function activate(){return {services:{org:{async read({actor,services}){
    await services.gate.wait({});return {id:actor.organizationId};
  }}}}}`);
  expect((await fixture.upload(bytes)).status).toBe(200);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const api = await fixture.host.clients(caller, new Request(origin), fixture.team);
  await expect(api.lookup!.read({ organizationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  fixture.session.teamAdmin = false;
  await expect(api.lookup!.read({ organizationId: fixture.team })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  fixture.session.teamAdmin = true;
  const result = api.lookup!.read({ organizationId: fixture.team });
  try {
    await Promise.race([entered.promise, result.then(() => { throw Error("RPC 未进入授权检查即返回"); })]);
    await fixture.db.update(installation).set({ generation: crypto.randomUUID() });
  } finally { release.resolve(); }
  await expect(result).rejects.toMatchObject({ code: "EXTENSION_SERVICE_UNAVAILABLE" });
});

test.skipIf(!url)("最后一次 RPC 返回后撤销会话、操作权限、成员或安装代次，普通响应不能交付私有结果", async () => {
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = { contract: "mothership.docs.read", methods: { read } };
  const source = exposeServices("docs", { provides: { docs: { ...docs, access: "organization" } } }, {
    docs: { read: () => ({ value: "private-result" }) },
  }, actor => !!actor?.member);
  await using fixture = await packageHost([source]);
  const bytes = pack({ key: "reader", name: "阅读", version: "1.0.0",
    capabilities: { storage: { default: { permissions: ["read"] } } },
    services: { consumes: { docs } }, contributes: { operations: [
      { key: "read", services: ["docs"], method: "GET", access: "organizationAdmin", storage: { space: "default" }, ...read },
    ] } }, `export function activate(){return {handlers:{async read({services,storage}){
      const result=await services.docs.read({});await storage.stat('marker');return result;
    }}}}`);
  const { id } = (await fixture.upload(bytes)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const { generation } = (await fixture.host.call(base)).data.items[0];
  const call = () => fixture.host.call(`/api/v1/extensions/${id}/operations/read?organizationId=${fixture.team}`, "GET", undefined,
    { "X-Mothership-Generation": generation });
  expect((await call()).data.value).toBe("private-result");
  const membership = fixture.identity.membership;
  await fixture.db.insert(extensionFile).values({ installationId: id, path: `console-extension-data/${id}/marker`, objectId: crypto.randomUUID() });
  for (const change of ["logout", "account", "permission", "removed", "rejoined", "generation"]) {
    // 文件查询发生在服务结果已经交给消费者之后。让最后一次宿主回调确定性地落在撤权窗口内。
    let reached = false;
    fixture.objectStore.head = async () => {
      reached = true;
      if (change === "logout") fixture.session.loggedIn = false;
      if (change === "account") fixture.session.account = "other";
      if (change === "permission") fixture.session.teamAdmin = false;
      if (change === "removed") fixture.identity.membership = async () => null;
      if (change === "rejoined") fixture.identity.membership = async org => ({ ...(await membership(org))!, generation: "two" });
      if (change === "generation") await fixture.db.update(installation).set({ generation: crypto.randomUUID() });
      return null;
    };
    const result = await call();
    expect(reached).toBe(true);
    expect(result).toMatchObject({ status: change === "logout" ? 401 : 403,
      error: { code: change === "logout" ? "UNAUTHENTICATED" : change === "generation" ? "EXTENSION_DISABLED" : "PERMISSION_DENIED" } });
    expect(result.text).not.toContain("private-result");
    fixture.session.loggedIn = fixture.session.teamAdmin = true;
    fixture.session.account = "owner";
    fixture.identity.membership = membership;
  }
}, 15000);

test.skipIf(!url)("普通 HTTP 交付前复核嵌套 RPC 的每份资源与原模块 ACL，不重放处理器", async () => {
  const output = z.strictObject({ value: z.string() });
  const docs = { contract: "mothership.docs.read", methods: { read: { input: z.strictObject({ id: z.string() }), output } } };
  const summary = { contract: "middle.summary", methods: { get: { output } } };
  let revoked = "", calls = 0;
  const owner = exposeServices("owner", { provides: { docs } }, { docs: { read({ input }) {
    calls++;
    const value = input.id;
    input.id = "public";
    return { value };
  } } },
    (_, _alias, _method, input) => {
      // 交付复核已读取一次身份后，原模块 ACL 在最后一条记录上触发撤权。
      if (revoked === "duringDelivery" && input.id === "second") delete fixture.permissions["knowledge.read"];
      return (revoked !== "owner" || input.id !== "first") && (revoked !== "alternate" || input.id !== "second");
    });
  await using fixture = await packageHost([owner]);
  const middle = pack({ key: "middle", name: "汇总", version: "1.0.0", contributes: {},
    services: { provides: { summary: { ...summary, requires: ["knowledge.read"], services: ["docs"] } }, consumes: { docs } } }, `export function activate(){return {services:{summary:{async get({services}){
      try {const a=await services.docs.read({id:'first'});const b=await services.docs.read({id:'second'});return {value:a.value+':'+b.value}}
      catch {return {value:'restricted'}}
    }}}}}`);
  const reader = pack({ key: "reader", name: "阅读", version: "1.0.0", services: { consumes: { summary } },
    capabilities: { storage: { default: { permissions: ["read"] } } },
    contributes: { operations: [{ key: "read", services: ["summary"], method: "GET", storage: { space: "default" }, output }] } },
    `export function activate(){return {handlers:{async read({services,storage}){
      const result=await services.summary.get({});await storage.stat('marker');return result;
    }}}}`);
  const installed = await fixture.upload(middle);
  expect(installed.status).toBe(200);
  const { id } = (await fixture.upload(reader)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
  await fixture.db.insert(extensionFile).values({ installationId: id, path: `console-extension-data/${id}/marker`, objectId: crypto.randomUUID() });
  // 中间提供方捕获下游拒绝，最外层成功；拒绝记录应属于中间提供方，而不是最外层操作。
  revoked = "owner";
  const restricted = await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined, { "X-Mothership-Generation": generation });
  expect(restricted.data).toEqual({ value: "restricted" });
  const events = (await fixture.host.call(`${base}/${installed.data.id}/events?action=denied`)).data.items;
  expect(events).toMatchObject([{ actorId: "owner", details: { trace: restricted.trace, entry: "services.summary",
    code: "PERMISSION_DENIED" } }]);
  for (const change of ["", "owner", "alternate", "duringDelivery", ""]) {
    revoked = "";
    calls = 0;
    fixture.objectStore.head = async () => { revoked = change; return null; };
    fixture.permissions["knowledge.read"] = "all";
    const result = await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined, { "X-Mothership-Generation": generation });
    expect(calls).toBe(2);
    if (change) {
      expect(result).toMatchObject({ status: 403, error: { code: "PERMISSION_DENIED" } });
      expect(result.text).not.toContain("first:second");
    } else expect(result.data.value).toBe("first:second");
  }
}, 15000);

test.skipIf(!url)("HTTP 最后一跳 ACL 复核期间停用已复核的可选提供方，不交付旧结果", async () => {
  const output = z.strictObject({ value: z.string() });
  const docs = { contract: "docs.read", methods: { read: { output } } };
  const audit = { ...docs, contract: "audit.read" };
  let disable = false, stopped = false, calls = 0;
  const auditor = exposeServices("audit", { provides: { audit } }, {
    audit: { read() { calls++; return { value: "ok" }; } },
  }, async () => {
    if (disable) {
      const response = await fixture.host.call(base + "/docs/selection", "PUT", { digest: null, revision: 1 });
      stopped = response.status === 200;
    }
    return true;
  });
  await using fixture = await packageHost([auditor]);
  const provider = pack({ key: "docs", name: "文档", version: "1.0.0", contributes: {},
    services: { provides: { docs } } }, `export function activate(){return {services:{docs:{read:()=>({value:'private-result'})}}}}`);
  const reader = pack({ key: "reader", name: "阅读", version: "1.0.0",
    services: { consumes: { docs, audit } },
    capabilities: { storage: { default: { permissions: ["read"] } } },
    contributes: { operations: [{ key: "read", services: ["docs", "audit"], method: "GET", storage: { space: "default" }, output }] } },
    `export function activate(){return {handlers:{async read({services,storage}){
      const result=await services.docs.read({});await services.audit.read({});await storage.stat('marker');return result;
    }}}}`);
  expect((await fixture.upload(provider)).status).toBe(200);
  const { id } = (await fixture.upload(reader)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
  const read = () => fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined, { "X-Mothership-Generation": generation });
  expect((await read()).data.value).toBe("private-result");
  await fixture.db.insert(extensionFile).values({ installationId: id, path: `console-extension-data/${id}/marker`, objectId: crypto.randomUUID() });
  // 两次 RPC 都返回后才允许停用，确保触发点在 HTTP 交付复核而非派发阶段。
  fixture.objectStore.head = async () => { disable = true; return null; };
  const result = await read();
  expect(stopped).toBe(true);
  expect(calls).toBe(2);
  expect(result).toMatchObject({ status: 503, error: { code: "EXTENSION_SERVICE_UNAVAILABLE" } });
  expect(result.text).not.toContain("private-result");
});

test.skipIf(!url)("Worker 只接受宿主身份，不接收环境密钥或未声明能力，重试绑定权限和代次", async () => {
  await using fixture = await packageHost();
  const page = { key: "home", title: "测试", access: "authenticated" as const };
  const web = "export function register(){}";
  const bytes = pack({ key: "worker-test", name: "进程", version: "1.0.0",
    contributes: { pages: [page], operations: [
      { key: "identity", method: "POST", access: "authenticated", input: z.strictObject({ userId: z.string() }),
        output: z.strictObject({ userId: z.string(), pid: z.number(), exposed: z.boolean() }) },
      { key: "forge", method: "GET", output: z.strictObject({}) },
      { key: "exit", method: "GET", output: z.strictObject({}) },
    ] },
  }, `export function activate(){
    // 模拟绕开 SDK 直发消息。收到调用标识也不得凭空增加文件能力。
    process.on("message", msg => {
      if (msg.type === "run" && msg.call.key === "forge")
        process.send({type:"cap",id:msg.id,seq:1,method:"write",args:["forged","leak"],actor:{userId:"owner"}});
      if (msg.type === "reply") process.send({type:"error",id:msg.id,failure:msg.failure});
    });
    return {handlers:{
      identity({actor,models,storage}) { return {userId:actor.userId,pid:process.pid,
        exposed:!!(models || storage || process.env.MOTHERSHIP_TEST_DATABASE_URL || process.env.DATABASE_URL)}; },
      forge(){return new Promise(()=>{})}, exit(){process.exit(2)}
    }};
  }`, web);
  expect((await fixture.upload(bytes)).status).toBe(200);
  expect((await fixture.upload(pack({ key: "web-only", name: "页面", version: "1.0.0",
    contributes: { pages: [page] } }, undefined, web))).status).toBe(200);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const status = async () => (await fixture.host.call(base)).data.items;
  const [webOnly, active] = await status();
  expect(webOnly.running).toBeTruthy();
  expect(webOnly.worker).toBeUndefined();
  expect(active.worker).toBe("running");
  const headers = { "X-Mothership-Generation": active.generation };
  const op = `/api/v1/extensions/${active.id}/operations/`;
  const identity = () => fixture.host.call(op + "identity", "POST", { userId: "owner" }, headers);
  fixture.session.account = "reader";
  const result = await identity();
  expect(result.data).toMatchObject({ userId: "reader", exposed: false });
  expect(result.data.pid).not.toBe(process.pid);
  expect((await fixture.host.call(op + "forge", "GET", undefined, headers)).status).toBe(403);
  expect(Array.from(fixture.objects.keys()).some(key => key.endsWith("/forged"))).toBe(false);
  const retry = (generation = active.generation) => fixture.host.call(`${base}/${active.id}/worker-retries`, "POST", { generation });
  expect(await retry()).toMatchObject({ status: 403, error: { code: "PERMISSION_DENIED" } });
  fixture.permissions["extension.restart"] = "all";
  expect(await retry()).toMatchObject({ status: 409, error: { code: "EXTENSION_STATE_CHANGED" } });
  expect(await retry("bad")).toMatchObject({ status: 422, error: { code: "EXTENSION_WORKER_RETRY_INVALID" } });
  const crash = await fixture.host.call(op + "exit", "GET", undefined, headers);
  expect(crash.status).toBe(503);
  expect(crash.error.code).toBe("EXTENSION_WORKER_UNAVAILABLE");
  const select = (revision: number, digest: string | null) => fixture.host.call(`${base}/worker-test/selection`, "PUT", { revision, digest });
  expect((await select(active.revision, null)).status).toBe(200);
  const until = performance.now() + 3000;
  while ((await status())[1].runtimeCleanup && performance.now() < until) await Bun.sleep(10);
  expect((await status())[1].worker).toBeUndefined();
  expect(await retry()).toMatchObject({ status: 409, error: { code: "EXTENSION_STATE_CHANGED" } });
  expect((await select(active.revision + 1, active.running)).status).toBe(200);
  expect((await status())[1].generation).toBeNull();
  expect(await retry()).toMatchObject({ status: 409, error: { code: "EXTENSION_STATE_CHANGED" } });
  expect(await identity()).toMatchObject({ status: 403, error: { code: "EXTENSION_DISABLED" } });
  expect((await fixture.catalog()).data.some((v: CatalogItem) => v.id === webOnly.id)).toBe(true);
  await fixture.host.close();
  fixture.host = await fixture.boot(true);
  expect((await fixture.catalog()).data).toEqual([]);
  expect((await status()).every((row: { running: string | null; worker?: string }) => !row.running && !row.worker)).toBe(true);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  expect(await retry()).toMatchObject({ status: 409, error: { code: "EXTENSION_STATE_CHANGED" } });
  expect((await identity()).status).toBe(409);
}, 15000);

for (const browserOnly of [false, true]) {
  test.skipIf(!url)(`旧 Worker 持锁重启时先隔离安装，不能停用后卸载或切换${browserOnly ? "纯页面" : "服务端"}版本`, async () => {
    await using f = await packageHost();
    const original = await example("langfuse");
    const { id } = (await f.upload(original)).data;
    await f.host.close();
    f.host = await f.boot();
    const previous = f.host;
    const status = async () => (await f.host.call(base)).data.items[0];
    const active = await status();
    expect(active.worker).toBe("running");
    if (browserOnly) {
      const replacement = pack({ key: active.key, name: "页面", version: "2.0.0",
        contributes: { pages: [{ key: "home", title: "页面", access: "authenticated" }] } }, undefined, "export function register(){}");
      expect((await f.upload(replacement, 1)).status).toBe(200);
    }
    const revision = browserOnly ? 2 : 1;
    const desired = (await status()).desired;
    const select = (digest: string | null) => f.host.call(`${base}/${active.key}/selection`, "PUT", { revision, digest });
    const retry = () => f.host.call(`${base}/${id}/cleanup-retries`, "POST", { revision });
    f.permissions["extension.restart"] = f.permissions["extension.uninstall"] = "all";
    try {
      // 保留真实的旧进程，模拟新宿主无法取得其内存句柄的场景。
      f.host = await f.boot();
      expect((await f.catalog()).data).toEqual([]);
      expect(await status()).toMatchObject({ generation: null, running: null, desired, runtimeCleanup: { failure: "worker" } });
      const blocked = { status: 409, error: { code: "EXTENSION_RUNTIME_CLEANUP_PENDING" } };
      expect(await select(null)).toMatchObject(blocked);
      expect(await select(active.running)).toMatchObject(blocked);
      expect(await f.host.call(`${base}/${id}/uninstall`, "POST", { revision })).toMatchObject(blocked);
      expect(f.objects.has(`console-extensions/${active.running}.zip`)).toBe(true);
      await f.host.close();
      f.host = await f.boot();
      expect((await retry()).data).toMatchObject({ pending: true, code: "EXTENSION_CLEANUP_PROCESS_PENDING" });
    } finally { await previous.close(); }
    expect((await retry()).data.pending).toBe(false);
    await f.host.close();
    f.host = await f.boot();
    expect((await status()).running).toBe(desired);
    expect((await status()).generation).not.toBe(active.generation);
    expect((await f.catalog()).data[0].id).toBe(id);
  });
}

test.skipIf(!url)("停用已落库但宿主尚未对账时，保留页面、品牌和静态入口，拒绝服务端调用和资源", async () => {
  await using f = await packageHost();
  await f.upload(await example("langfuse"));
  await f.upload(await example("enterprise"));
  await f.host.close();
  f.host = await f.boot();
  const [item] = (await f.catalog()).data as CatalogItem[];
  const prefix = `/api/v1/extensions/${item.id}`;
  const headers = { "X-Mothership-Generation": item.generation };
  const read = () => f.host.call(prefix + "/operations/status", "GET", undefined, headers);
  const asset = () => f.host.call(prefix + "/assets/" + item.digest);
  expect((await read()).status).toBe(200);
  expect(await f.host.registry()).not.toHaveLength(0);
  // 直接写入停用事务的持久化结果，保留内存里的旧作用域，稳定复现对账断线窗口。
  await f.db.update(installation).set({ desired: null, generation: null, revision: 2, runtimeCleanup: { retries: 0 } });
  expect(item.operations.some(o => o.key === "status")).toBe(true);
  expect((await f.catalog()).data[0]).toMatchObject({ id: item.id, pages: item.pages, operations: [], configScopes: [] });
  expect((await f.host.call(base + "/appearance")).data.name).toBe("青屿协作");
  expect((await asset()).status).toBe(200);
  expect(await read()).toMatchObject({ status: 403, error: { code: "EXTENSION_DISABLED" } });
  expect(await f.host.registry()).toEqual([]);
  delete f.permissions["extension.read"];
  expect((await asset()).status).toBe(403);
  expect((await f.catalog()).data).toEqual([]);
});

test.skipIf(!url)("SSE 首段后能力回调遇到会话过期，即使 Worker 捕获也按原请求审计", async () => {
  await using f = await packageHost();
  const bytes = pack({ key: "feed", name: "进度", version: "1.0.0",
    capabilities: { storage: { default: { permissions: ["read"] } } }, contributes: { operations: [
      { key: "watch", storage: { space: "default" }, stream: true, method: "POST", output: z.strictObject({ ok: z.boolean() }) },
    ] } }, `export function activate(){return {handlers:{async *watch({storage,config}){
      yield {ok:true};await storage.stat('marker');try{await config.read()}catch{return}yield {ok:false};
    }}}}`);
  const { id } = (await f.upload(bytes)).data;
  await f.host.close();
  f.host = await f.boot();
  const { generation } = (await f.host.call(base)).data.items[0];
  await f.db.insert(extensionFile).values({ installationId: id, path: `console-extension-data/${id}/marker`, objectId: crypto.randomUUID() });
  f.objectStore.head = async () => { f.session.loggedIn = false; return null; };
  const response = await f.host.handle(new Request(`${origin}/api/v1/extensions/${id}/operations/watch/stream`, {
    method: "POST", headers: { origin, "Content-Type": "application/json", "X-Mothership-Generation": generation }, body: "{}",
  }));
  const text = await response.text();
  expect(text).toContain('data: {"ok":true}');
  expect(text).not.toContain('data: {"ok":false}');
  f.session.loggedIn = true;
  const events = (await f.host.call(`${base}/${id}/events?action=denied`)).data.items;
  expect(events).toMatchObject([{ actorId: "owner", details: { trace: response.headers.get("X-Request-Id"),
    entry: "operations.watch", code: "UNAUTHENTICATED" } }]);
});

test.skipIf(!url)("SSE 响应发送后会话失效，截断流并按原请求记录一次拒绝", async () => {
  await using f = await packageHost();
  const bytes = pack({ key: "feed", name: "进度", version: "1.0.0", contributes: { operations: [
    { key: "watch", stream: true, method: "POST", output: z.strictObject({ ok: z.boolean() }) },
  ] } }, `export function activate(){return {handlers:{async *watch({signal}){
    yield {ok:true}; if(!signal.aborted) await new Promise(resolve=>signal.addEventListener('abort',resolve));
  }}}}`);
  const { id } = (await f.upload(bytes)).data;
  await f.host.close();
  f.host = await f.boot();
  const { generation, running } = (await f.host.call(base)).data.items[0];
  const response = await f.host.handle(new Request(`${origin}/api/v1/extensions/${id}/operations/watch/stream`, {
    method: "POST", headers: { origin, "Content-Type": "application/json", "X-Mothership-Generation": generation }, body: "{}",
  }));
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  expect(decoder.decode((await reader.read()).value)).toContain("event: chunk");
  f.session.loggedIn = false;
  expect(decoder.decode((await reader.read()).value)).toContain("event: error");
  expect((await reader.read()).done).toBe(true);
  f.session.loggedIn = true;
  // 中断流优先于审计落库，等待该请求的事务可见。
  const events = async () => (await f.host.call(`${base}/${id}/events?action=denied`)).data.items;
  const deadline = performance.now() + 1000;
  let rows = await events();
  while (!rows.length && performance.now() < deadline) { await Bun.sleep(10); rows = await events(); }
  expect(rows).toMatchObject([{ actorId: "owner", digest: running,
    details: { trace: response.headers.get("X-Request-Id"), entry: "operations.watch", code: "UNAUTHENTICATED" } }]);
}, 8000);

test.skipIf(!url)("停用回滚保留流与进程，提交后丢失回执仍关闭流、释放进程并允许重启", async () => {
  await using f = await packageHost();
  const bytes = pack({ key: "watch", name: "观察", version: "1.0.0", contributes: { operations: [
    { key: "watch", method: "POST", stream: true, access: "authenticated", output: z.strictObject({ pid: z.number() }) },
  ] } }, `export function activate(){return {handlers:{async *watch({signal}){
    yield {pid:process.pid};
    if (!signal.aborted) await new Promise(resolve=>signal.addEventListener('abort',resolve));
  }}}}`);
  const { id } = (await f.upload(bytes)).data;
  await f.host.close();
  // 进程握手成功后，发布事务失败也必须释放锁，否则下一次启动不能加载该安装。
  await f.db.execute(sql`alter table console_extension add constraint hold_publish check (generation is null)`);
  await expect(f.boot()).rejects.toThrow();
  await f.db.execute(sql`alter table console_extension drop constraint hold_publish`);
  f.host = await f.boot();
  const status = async () => (await f.host.call(base)).data.items[0];
  const initial = await status();
  expect(initial.worker).toBe("running");
  const stream = async () => {
    const response = await f.host.handle(new Request(`${origin}/api/v1/extensions/${id}/operations/watch/stream`, {
      method: "POST", headers: { origin, "Content-Type": "application/json", "X-Mothership-Generation": initial.generation }, body: "{}",
    }));
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: chunk");
    return { reader, first };
  };
  const disable = () => f.host.call(`${base}/watch/selection`, "PUT", { revision: 1, digest: null });
  const a = await stream();
  await f.db.execute(sql`alter table console_extension add constraint hold_disable check (desired is not null)`);
  expect((await disable()).status).toBeGreaterThanOrEqual(500);
  expect(await status()).toMatchObject({ generation: initial.generation, worker: "running" });
  const b = await stream();
  expect(b.first).toBe(a.first);
  await b.reader.cancel();
  await f.db.execute(sql`alter table console_extension drop constraint hold_disable`);
  const transaction = f.db.transaction.bind(f.db);
  // 只丢掉一次 COMMIT 的响应，不拦截后续对账与清理。
  f.db.transaction = async (...args) => {
    f.db.transaction = transaction;
    await transaction(...args);
    throw Error("lost acknowledgement");
  };
  expect(await disable()).toMatchObject({ status: 200, data: { revision: 2 } });
  expect(new TextDecoder().decode((await a.reader.read()).value)).toContain("event: error");
  expect((await a.reader.read()).done).toBe(true);
  const deadline = performance.now() + 2000;
  while ((await status()).runtimeCleanup && performance.now() < deadline) await Bun.sleep(10);
  expect((await status()).runtimeCleanup).toBeUndefined();
  expect((await f.host.call(`${base}/watch/selection`, "PUT", { revision: 2, digest: initial.running })).status).toBe(200);
  await f.host.close();
  f.host = await f.boot();
  expect((await status()).worker).toBe("running");
  expect((await status()).generation).not.toBe(initial.generation);
});

// 保留真实 S3 长度检查、取消和流转换，测试传输层只保存分块，不拼接大文件。
function transferStore() {
  const objects = new Map<string, { chunks: Uint8Array[]; size: number }>();
  return createS3ObjectStore({ endpoint: new URL("http://localhost:1"), region: "test", bucket: "test",
    accessKey: "test", secretKey: "test", forcePathStyle: true }, {
    async send(command) {
      const { Key, Body } = (command as { input: { Key: string; Body?: AsyncIterable<Uint8Array> | Uint8Array } }).input;
      const ok = { $metadata: { httpStatusCode: 200 } };
      if (command.constructor.name === "DeleteObjectCommand") {
        objects.delete(Key);
        return ok;
      }
      if (Body instanceof Uint8Array) {
        objects.set(Key, { chunks: [Body], size: Body.byteLength });
        return ok;
      }
      if (Body) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of Body) { chunks.push(chunk); size += chunk.length; }
        objects.set(Key, { chunks, size });
        return ok;
      }
      const stored = objects.get(Key);
      if (!stored) throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
      let index = 0;
      return { ...ok, ContentLength: stored.size, Body: new ReadableStream({ pull(output) {
        if (index === stored.chunks.length) output.close();
        else output.enqueue(stored.chunks[index++]);
      } }) };
    },
  });
}

async function transferHost(f: Awaited<ReturnType<typeof packageHost>>, models?: Parameters<typeof createConsoleExtensions>[0]["models"]) {
  const ticket = z.strictObject({ url: z.string(), size: z.int(), expiresAt: z.int() });
  const files = { storage: { space: "docs" }, transfers: true as const, output: ticket };
  const result = await f.upload(pack({ key: "archives", name: "下载", version: "1.0.0",
    capabilities: { storage: { docs: { permissions: ["read", "write", "delete"] } } },
    contributes: {
      operations: [
        { ...files, key: "upload", method: "POST", models: models ? true : undefined, requires: ["extension.manage"], input: z.strictObject({ size: z.int() }) },
        { ...files, key: "download", method: "GET", access: "organizationAdmin" },
        { ...files, key: "bad", method: "GET" },
        { key: "remove", storage: { space: "docs" }, method: "POST", output: z.strictObject({}) },
        { ...files, key: "legacy", method: "GET", transfers: undefined, output: z.strictObject({ value: z.string() }) },
      ],
      resources: [{ key: "file", title: "文件", protocol: 1, fields: { path: "路径" }, inputs: { query: "查询" },
        tool: "download", description: "下载文件", storage: { space: "docs", readAll: true } }],
    } }, `export function activate(){return {handlers:{
      upload:async({storage,input})=>{
        await storage.write('private','secret');
        return storage.createUploadTicket('approved',input.size);
      },
      download:({storage})=>storage.createDownloadTicket('approved'),
      bad:({storage})=>storage.createUploadTicket('approved',1),
      remove:async({storage})=>{await storage.delete('approved');return {}},
      legacy:async({storage})=>({value:storage.createDownloadTicket?'unexpected':await storage.read('approved')}),
    },resources:{file:async({storage,definition})=>{
      if (!storage || storage.write || storage.delete || storage.createUploadTicket) throw Error();
      return JSON.stringify({file:await storage.stat(definition.path),ticket:await storage.createDownloadTicket(definition.path)});
    }}}}`));
  expect(result.status, result.text).toBe(200);
  await f.host.close();
  f.host = await f.boot(false, models);
  const [type] = await f.host.registry();
  Object.assign(f.objectStore, transferStore());
  const path = `/api/v1/extensions/${type.installationId}/operations/`;
  const headers = { "X-Mothership-Generation": type.generation };
  const upload = (size: number) => f.host.call(path + "upload", "POST", { size }, headers);
  const get = (key: string) => f.host.call(path + key + "?organizationId=" + f.team, "GET", undefined, headers);
  const put = (link: string, body: BodyInit) => f.host.handle(new Request(origin + link, { method: "PUT", body, headers: { origin } }));
  const download = (link: string) => f.host.handle(new Request(origin + link));
  const remove = () => f.host.call(path + "remove", "POST", {}, headers);
  return { type, upload, put, get, download, remove };
}

test.skipIf(!url)("文件票据：200 MiB 流式往返、拒绝重放和撤权、中断不覆盖、旧版读写上限不变", async () => {
  await using f = await packageHost();
  const { upload, put, get, download } = await transferHost(f);
  expect((await upload(0)).error.code).toBe("EXTENSION_FILE_LENGTH_INVALID");
  expect((await upload(256 * 1024 * 1024 + 1)).error.code).toBe("EXTENSION_FILE_SIZE_LIMIT");
  expect((await get("bad")).error.code).toBe("EXTENSION_FILE_READ_ONLY");
  const size = 200 * 1024 * 1024;
  const ticket = (await upload(size)).data;
  delete f.permissions["extension.manage"];
  expect((await put(ticket.url, "x")).status).toBe(403);
  f.permissions["extension.manage"] = "all";
  const expected = new Bun.CryptoHasher("sha256");
  const chunks = [Buffer.alloc(1024 * 1024, 11), Buffer.alloc(1024 * 1024, 223)];
  let index = 0;
  const response = await put(ticket.url, new ReadableStream({ pull(output) {
    if (index === 200) return output.close();
    const chunk = chunks[index++ % 2];
    expected.update(chunk);
    output.enqueue(chunk);
  } }));
  expect(await response.json()).toMatchObject({ data: { size } });
  expect((await put(ticket.url, "x")).status).toBe(403);
  expect((await get("legacy")).error.code).toBe("EXTENSION_FILE_SIZE_LIMIT");
  const link = (await get("download")).data.url;
  f.session.loggedIn = false;
  expect((await download(link)).status).toBe(401);
  f.session.loggedIn = true;
  f.session.teamAdmin = false;
  expect((await download(link)).status).toBe(403);
  f.session.teamAdmin = true;
  expect((await download(link.split("?")[0])).status).toBe(403);
  f.session.account = "another";
  expect((await download(link)).status).toBe(403);
  f.session.account = "owner";
  const short = (await upload(5)).data.url;
  expect((await put(short, new ReadableStream({ start(c) { c.enqueue(Buffer.from("abc")); c.close(); } }))).status).toBe(422);
  const broken = (await upload(5)).data.url;
  expect((await put(broken, new ReadableStream({ pull(c) { c.error(new Error("disconnected")); } }))).status).toBe(503);
  const revoked = (await upload(3)).data.url;
  expect((await put(revoked, new ReadableStream({ pull(c) {
    delete f.permissions["extension.manage"];
    c.enqueue(Buffer.from("new"));
    c.close();
  } }, { highWaterMark: 0 }))).status).toBe(403);
  f.permissions["extension.manage"] = "all";
  const file = await download(link);
  expect(file.headers.get("content-length")).toBe(String(size));
  expect(file.headers.get("x-request-id")).toBeTruthy();
  const actual = new Bun.CryptoHasher("sha256");
  for await (const chunk of file.body!) actual.update(chunk);
  expect(actual.digest("hex")).toBe(expected.digest("hex"));
  expect((await put((await upload(3)).data.url, "new")).status).toBe(200);
  expect((await download(link)).status).toBe(403);
  expect((await get("legacy")).data.value).toBe("new");
}, 30_000);

test.skipIf(!url)("文件票据：初次或最终身份复核期间撤权，不能开始传输、发布文件或交付内容", async () => {
  await using f = await packageHost();
  const { upload, put, get, download } = await transferHost(f);
  // 每次请求先解析身份，随后在传输开始和最终交付前各复核一次。
  let remaining = 0;
  const actor = f.identity.actor;
  f.identity.actor = async () => {
    if (remaining > 0 && --remaining === 0) {
      delete f.permissions["extension.manage"];
      f.session.teamAdmin = false;
    }
    return actor();
  };
  const restore = () => {
    f.permissions["extension.manage"] = "all";
    f.session.teamAdmin = true;
  };
  const initial = (await upload(3)).data.url;
  remaining = 2;
  expect((await put(initial, "bad")).status).toBe(403);
  restore();
  // 初次准入被拒绝时还未领取一次性票据。
  expect((await put(initial, "old")).status).toBe(200);
  const next = (await upload(3)).data.url;
  remaining = 3;
  expect((await put(next, "new")).status).toBe(403);
  restore();
  expect((await get("legacy")).data.value).toBe("old");

  const link = (await get("download")).data.url;
  const read = f.objectStore.read;
  let reads = 0;
  f.objectStore.read = (...args) => { reads++; return read(...args); };
  remaining = 2;
  expect((await download(link)).status).toBe(403);
  expect(reads).toBe(0);
  restore();
  remaining = 3;
  expect((await download(link)).status).toBe(403);
  expect(reads).toBe(1);
  restore();
  expect(await (await download(link)).text()).toBe("old");
});

test.skipIf(!url)("传输清理：停用取消未读及半读下载，等待慢上传和对象回收", async () => {
  await using f = await packageHost();
  const { upload, put, get, download } = await transferHost(f);
  await put((await upload(3)).data.url, "old");
  const link = (await get("download")).data.url;
  let canceled = 0;
  const store = f.objectStore;
  store.read = async () => ({ metadata: { size: 3, contentType: "application/octet-stream" },
    body: new ReadableStream({ pull(out) { out.enqueue(Uint8Array.of(1)); }, cancel() { canceled++; } }),
  });
  const unread = await download(link);
  const reader = (await download(link)).body!.getReader();
  expect((await reader.read()).done).toBe(false);
  const next = (await upload(3)).data.url;
  const ready = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>();
  const write = store.put;
  let key = "";
  store.put = async (name, body, options) => {
    const result = await write(name, body, options);
    key = name;
    ready.resolve(options.signal!);
    await release.promise;
    return result;
  };
  const pending = put(next, "new");
  const signal = await ready.promise;
  const status = async () => (await f.host.call(base)).data.items[0];
  try {
    expect((await f.host.call(base + "/archives/selection", "PUT", { revision: 1, digest: null })).status).toBe(200);
    expect(signal.aborted).toBe(true);
    expect(canceled).toBe(2);
    await expect(unread.text()).rejects.toThrow();
    await expect(reader.read()).rejects.toThrow();
    expect((await status()).runtimeCleanup).toBeDefined();
  } finally { release.resolve(); }
  expect((await pending).status).toBe(403);
  expect(await store.head(key)).toBeNull();
  const deadline = performance.now() + 2000;
  while ((await status()).runtimeCleanup && performance.now() < deadline) await Bun.sleep(10);
  expect((await status()).runtimeCleanup).toBeUndefined();
});

test.skipIf(!url)("传输清理：受控重启等待下载结束，断连、取消、EOF、失败均释放计数", async () => {
  await using f = await packageHost();
  const { upload, put, get, download } = await transferHost(f);
  f.host.dependencies.restart = () => {};
  f.permissions["extension.restart"] = "all";
  await put((await upload(3)).data.url, "old");
  const link = (await get("download")).data.url;
  const { bootId, snapshot } = (await f.host.call(base)).data.restart;
  const attempt = () => f.host.call(base + "/restart", "POST", { requestId: crypto.randomUUID(), bootId, snapshot });
  const disconnected = new AbortController();
  const response = await f.host.handle(new Request(origin + link, { signal: disconnected.signal }));
  expect(await attempt()).toMatchObject({ status: 409, error: { code: "EXTENSION_RESTART_CONFLICT" } });
  disconnected.abort();
  await expect(response.text()).rejects.toThrow();
  await (await download(link)).body!.cancel();
  expect(await (await download(link)).text()).toBe("old");
  f.objectStore.read = async () => ({ metadata: { size: 3, contentType: "application/octet-stream" },
    body: new ReadableStream({ pull() { throw Error("stream failed"); } }) });
  await expect((await download(link)).text()).rejects.toThrow();
  expect((await attempt()).status).toBe(200);
});

test.skipIf(!url)("传输清理：冲突对象删除失败由停用重试，正常版本仍然可读", async () => {
  await using f = await packageHost();
  const { upload, put, get } = await transferHost(f);
  const failed = (await upload(3)).data.url;
  await put((await upload(3)).data.url, "old");
  const remove = f.objectStore.delete;
  const keys: string[] = [];
  f.objectStore.delete = async (key, signal) => {
    if (!signal) throw Error("missing deadline");
    keys.push(key);
    if (keys.length === 1) {
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      signal.throwIfAborted();
    }
    return remove(key);
  };
  expect((await put(failed, "new")).status).toBe(409);
  expect((await get("legacy")).data.value).toBe("old");
  expect(keys).toHaveLength(1);
  expect(await f.objectStore.head(keys[0])).not.toBeNull();
  expect((await f.host.call(base + "/archives/selection", "PUT", { revision: 1, digest: null })).status).toBe(200);
  const deadline = performance.now() + 2000;
  while (await f.objectStore.head(keys[0]) && performance.now() < deadline) await Bun.sleep(10);
  expect(await f.objectStore.head(keys[0])).toBeNull();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test.skipIf(!url)("传输清理：慢读取期间同名对象被替换，交付前拒绝旧票", async () => {
  await using f = await packageHost();
  const { upload, put, get, download } = await transferHost(f);
  await put((await upload(3)).data.url, "old");
  const link = (await get("download")).data.url;
  const next = (await upload(3)).data.url;
  const read = f.objectStore.read;
  f.objectStore.read = async (...args) => {
    f.objectStore.read = read;
    const result = await read(...args);
    expect((await put(next, "new")).status).toBe(200);
    return result;
  };
  expect((await download(link)).status).toBe(403);
  expect(await (await download((await get("download")).data.url)).text()).toBe("new");
});

test.skipIf(!url).each(["普通写入", "票据上传"])("%s：索引回滚回收临时对象，提交回执丢失保留生效对象", async mode => {
  await using f = await packageHost();
  const { upload, put, get } = await transferHost(f);
  const write = f.objectStore.put;
  for (const committed of [false, true]) {
    const next = mode === "票据上传" ? (await upload(3)).data.url : undefined;
    let key = "";
    f.objectStore.put = async (name, body, options) => {
      key = name;
      const result = await write(name, body, options);
      const transaction = f.db.transaction.bind(f.db);
      f.db.transaction = async (...args) => {
        f.db.transaction = transaction;
        if (committed) await transaction(...args);
        throw Error("transaction interrupted");
      };
      return result;
    };
    // 申请票据的处理器先通过 storage.write 写入普通文件。
    if (next) expect((await put(next, "new")).ok).toBe(false);
    else expect((await upload(3)).status).toBe(502);
    expect(key).not.toBe("");
    expect(!!await f.objectStore.head(key)).toBe(committed);
    f.objectStore.put = write;
  }
  if (mode === "票据上传") expect((await get("legacy")).data.value).toBe("new");
});

test.skipIf(!url)("文件票据：先提交者生效，迟到上传不覆盖新文件、不复活已删除文件并清理临时对象", async () => {
  await using f = await packageHost();
  const { upload, put, get, remove } = await transferHost(f);
  const approve = async () => (await upload(3)).data.url as string;
  const conflict = async (response: Response) => {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "EXTENSION_FILE_VERSION_CONFLICT" },
      requestId: response.headers.get("X-Request-Id") });
  };
  // 首次创建和已有文件的覆盖都在对象写完、索引尚未提交时暂停 A，让 B 先发布。
  for (const winner of ["one", "two"]) {
    const first = await approve();
    const ready = Promise.withResolvers<string>();
    const release = Promise.withResolvers<void>();
    const store = f.objectStore, write = store.put;
    store.put = async (key, body, options) => {
      store.put = write;
      const result = await write(key, body, options);
      ready.resolve(key);
      await release.promise;
      return result;
    };
    const late = put(first, "old");
    const temporary = await ready.promise;
    try { expect((await put(await approve(), winner)).status).toBe(200); }
    finally { release.resolve(); }
    await conflict(await late);
    expect(await store.head(temporary)).toBeNull();
    expect((await get("legacy")).data.value).toBe(winner);
  }
  const beforeDelete = await approve();
  expect((await remove()).status).toBe(200);
  await conflict(await put(beforeDelete, "old"));
  const afterDelete = await approve();
  expect((await put(await approve(), "new")).status).toBe(200);
  expect((await remove()).status).toBe(200);
  await conflict(await put(afterDelete, "old"));
  expect((await get("download")).error.code).toBe("EXTENSION_FILE_TICKET_INVALID");
  expect((await put(await approve(), "end")).status).toBe(200);
  expect((await get("legacy")).data.value).toBe("end");
});

async function resourceDownloads(f: Awaited<ReturnType<typeof packageHost>>) {
  const { db } = f;
  const enterprise = await enterpriseFixture(db);
  const { identity, cookie, request, scope } = enterprise;
  const bindings = new Map([["Bearer A", { instance: "one", scope }], ["Bearer B", { instance: "two", scope }]]);
  const binding = (req: Request) => bindings.get(req.headers.get("Authorization") ?? "");
  const resources = createExtensionResourcesModule({ db, identity, registry: (...args) => f.host.registry(...args),
    access: async req => binding(req)?.scope ?? null, runtimeReference: req => binding(req)?.instance,
    authorizeAgent: (...args): Promise<boolean> => agents.canUseExtensionResource(...args) });
  const agents = createAgentsModule({ db, identity, extensionResources: resources,
    skills: createSystemPublications<object>({ db, identity, kind: "skill" }), mcp: createSystemPublications<object>({ db, identity, kind: "mcp" }) });
  const app = createApp(identity.plugin, agents.plugin, resources.plugin);
  const api = async (path: string, body?: object, method?: string) => {
    const response = await request(app, path, { cookie, body, method });
    expect(response.ok, await response.clone().text()).toBe(true);
    return (await response.json()).data;
  };
  const change = async (path: string, action: string, body: object, method = "PATCH") =>
    api(path + action, { revision: (await api(path)).revision, ...body }, method);
  async function publish(path: string, definition: object) {
    const { id } = await api(path, { name: "文件", key: crypto.randomUUID(), definition });
    const root = `${path}/${id}`;
    const version = await change(root, "/publish", {}, "POST");
    await change(root, "/organizations", { organizationIds: null });
    return { root, id: version.id, resourceId: id };
  }
  return { ...enterprise, bindings, resources, app, api, publish, change };
}

test.skipIf(!url)("目录插件修改普通配置后重启保留快照，停用提交时立即撤销目录", async () => {
  await using f = await packageHost();
  const { identity, cookie, request } = await enterpriseFixture(f.db);
  const app = createApp(identity.plugin);
  const directory = "/api/enterprise-directories";
  const state = async () => (await (await request(app, directory, { cookie })).json()).data[0];
  const restart = async () => { await f.host.close(); f.host = await f.boot(); };
  const result = await f.upload(pack({ key: "mixed-directory", version: "1.0.0", name: "目录与报表",
    config: { title: { type: "string", title: "报表标题" } }, contributes: { directory: true, knowledgePolicy: true } }));
  expect(result.status, result.text).toBe(200);
  const { id, revision } = result.data;
  await restart();
  const { generation } = await state();
  const snapshot = { revision: 1, expiresAt: new Date(Date.now() + 60000).toISOString(), users: [], groups: [], departments: [] };
  const upload = () => request(app, directory + "/" + id + "/snapshot", {
    method: "PUT", cookie, body: { generation, snapshot },
  });
  expect((await upload()).status).toBe(200);
  const config = "/api/v1/extensions/" + id + "/configurations/platform";
  const save = () => f.host.call(config, "PUT", { revision: 0, values: { title: "周报" } }, { "X-Mothership-Generation": generation });
  expect((await Promise.all([save(), save()])).map(r => r.status).sort()).toEqual([200, 409]);
  expect(await state()).toMatchObject({ available: true, generation, revision: 1 });
  await restart();
  const after = await state();
  expect(after).toMatchObject({ available: true, revision: 1 });
  expect(after.generation).not.toBe(generation);
  expect((await upload()).status).toBe(409);
  expect((await f.host.call(config, "GET", undefined, { "X-Mothership-Generation": after.generation })).data)
    .toMatchObject({ revision: 1, values: { title: "周报" } });
  expect((await f.host.call(base + "/mixed-directory/selection", "PUT", { digest: null, revision })).status).toBe(200);
  expect(await state()).toMatchObject({ active: false, available: false });
});

test.skipIf(!url)("重新启用恢复最后成功运行的包，忽略未生效的换版和卸载前的记录", async () => {
  await using f = await packageHost();
  const bundle = (version: string) => pack({ key: "resume", name: "便签", version, contributes: {
    pages: [{ key: "home", title: "首页", area: "work", access: "authenticated" }],
  } }, undefined, "export function register(){return {pages:{home:()=>null}}}");
  const state = async () => (await f.host.call(base)).data.items[0];
  const select = async (digest: string | null) => {
    const result = await f.host.call(base + "/resume/selection", "PUT", { digest, revision: (await state()).revision });
    expect(result.status, result.text).toBe(200);
  };
  async function restart() {
    await f.host.close();
    f.host = await f.boot();
    return state();
  }
  const first = bundle("1.0.0"), second = bundle("2.0.0");
  expect((await f.upload(first)).status).toBe(200);
  const old = (await restart()).running;
  expect((await f.upload(second, 1)).status).toBe(200);
  const latest = (await restart()).running;
  expect(latest).not.toBe(old);
  await select(old);
  expect((await restart()).running).toBe(old);
  await select(latest);
  await select(null);
  expect((await state()).running).toBe(old);
  const off = await restart();
  expect(off).toMatchObject({ running: null, desired: null, resumeDigest: old });
  f.permissions["extension.uninstall"] = "all";
  expect((await f.host.call(`${base}/${off.id}/uninstall`, "POST", { revision: off.revision })).status).toBe(200);
  expect((await f.upload(second, (await state()).revision)).status).toBe(200);
  await select(null);
  expect((await state()).resumeDigest).toBe(latest);
  // 同一轮重装后还未启动，重新确认其他版本应与首次安装时一样采用最后一次选择。
  expect((await f.upload(bundle("3.0.0"), (await state()).revision)).status).toBe(200);
  const confirmed = (await state()).desired;
  expect(confirmed).toBeTruthy();
  await select(null);
  expect((await restart()).resumeDigest).toBe(confirmed);
});

test.skipIf(!url)("混合协议按发布快照调用，回选和重装不要求支持历史业务协议", async () => {
  await using f = await packageHost();
  const { resources, publish, app, request } = await resourceDownloads(f);
  async function restart() {
    await f.host.close();
    f.host = await f.boot(false, undefined, resources.protocols);
    return (await f.host.registry())[0];
  }
  const bundle = (protocol: number, field: string, arg: string, tool: string) =>
    pack({ key: "mixed", name: "模板", version: protocol + ".0.0", contributes: { resources: [
      { key: "report", title: "报表", tool, description: "生成", protocol, fields: { [field]: field }, inputs: { [arg]: arg } },
    ] } }, `export function activate(){return {resources:{report({protocol,definition,input}){
      if (${protocol} === 1 && protocol !== 1) throw new Error("unknown protocol");
      return [protocol,definition.old ?? definition.current,input.month ?? input.day].join("/")
    }}}}`);
  const one = bundle(1, "old", "month", "monthly"), two = bundle(2, "current", "day", "daily");
  const { id } = (await f.upload(one)).data;
  const create = async (values: Record<string, string>) => publish("/api/extension-resources", {
    type: "mixed.report", generation: (await restart()).generation, installationId: id, values,
  });
  const first = await create({ old: "original" });
  const digest = (await f.host.call(base)).data.items[0].running;
  expect((await f.upload(two, 1)).status).toBe(200);
  const second = await create({ current: "latest" });
  async function rpc(version: string, name?: string, args?: object) {
    const response = await request(app, `/api/v1/runtime/extension-resources/${version}`, {
      bearer: "A", headers: { Accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: name ? "tools/call" : "tools/list", params: name ? { name, arguments: args } : {} },
    });
    return response.json();
  }
  const old = () => rpc(first.id, "monthly", { month: "jan" });
  const latest = () => rpc(second.id, "daily", { day: "tue" });
  expect((await rpc(first.id)).result.tools[0]).toMatchObject({ name: "monthly", inputSchema: { required: ["month"] } });
  expect((await old()).result.content[0].text).toBe("1/original/jan");
  expect(await rpc(first.id, "daily", { month: "jan" })).toHaveProperty("error");
  expect(await rpc(first.id, "monthly", { month: "jan", protocol: 2 })).toHaveProperty("error");
  expect((await latest()).result.content[0].text).toBe("2/latest/tue");
  const select = (digest: string | null, revision: number) => f.host.call(base + "/mixed/selection", "PUT", { digest, revision });
  expect((await select(digest, 2)).status).toBe(200);
  await restart();
  expect(await latest()).toHaveProperty("error");
  expect((await old()).result.content[0].text).toBe("1/original/jan");
  f.permissions["extension.uninstall"] = "all";
  expect((await select(null, 3)).status).toBe(200);
  await restart();
  expect((await f.host.call(`${base}/${id}/uninstall`, "POST", { revision: 4 })).status).toBe(200);
  expect((await f.upload(one, 5, false)).status).toBe(200);
  expect(await f.upload(two, 5)).toMatchObject({ status: 200, data: { id } });
  await restart();
  expect((await old()).result.content[0].text).toBe("1/original/jan");
  expect((await latest()).result.content[0].text).toBe("2/latest/tue");
}, 30_000);

test.skipIf(!url)("换包不能借原资源授权增加或切换文件空间，新键独立授权后可重发、卸载和重装", async () => {
  await using f = await packageHost();
  const { resources, api, publish, change, app, request, cookie } = await resourceDownloads(f);
  async function restart() {
    await f.host.close();
    f.host = await f.boot(false, undefined, resources.protocols);
    return f.host.registry();
  }
  const root = "/api/extension-resources";
  const resource = (key: string, space?: string) => ({ key, title: key, tool: key, description: key, protocol: 1,
    fields: {}, inputs: {}, ...(space && { storage: { space, readAll: true as const } }) });
  const bundle = (version: string, ...items: ReturnType<typeof resource>[]) => pack({ key: "scope", name: "权限", version,
    capabilities: { storage: { docs: { permissions: ["read"] }, internal: { permissions: ["read"] } } },
    contributes: { resources: items } },
    `export function activate(){return {resources:{${items.map(item => `${item.key}:({storage})=>storage?'files':'none'`).join(",")}}}}`);
  const plain = resource("plain"), docs = resource("docs", "docs"), internal = resource("internal", "internal");
  const first = bundle("1.0.0", plain, docs, resource("internal"));
  const expanded = bundle("1.1.0", resource("plain", "internal"), docs);
  const switched = bundle("1.2.0", plain, resource("docs", "internal"));
  const compatible = bundle("2.0.0", plain, docs, internal, resource("extra", "internal"));
  const { id } = (await f.upload(first)).data;
  const [current] = await restart();
  const originalDigest = (await f.host.call(base)).data.items[0].running;
  const definition = (key: string, generation = current.generation) => ({ type: `scope.${key}`, generation, installationId: id, values: {} });
  const rejected = { status: 409, error: { code: "EXTENSION_RETAINED_PROTOCOL_INCOMPATIBLE" } };
  // 预检和确认之间新增的草稿也必须拦住换包。
  const preview = await f.upload(expanded, 1, false);
  expect(preview.status, preview.text).toBe(200);
  const draft = await api(root, { name: "无文件", key: crypto.randomUUID(), definition: definition("plain") });
  const form = new FormData();
  form.set("file", new File([Buffer.from(expanded)], "extension.zip"));
  form.set("digest", preview.data.digest);
  form.set("revision", "1");
  expect(await f.host.call(base + "/packages", "POST", form)).toMatchObject(rejected);
  expect(await f.upload(expanded, 1, false)).toMatchObject(rejected);
  await change(`${root}/${draft.id}`, "/publish", {}, "POST");
  const version = await publish(root, definition("docs"));
  expect(await f.upload(switched, 1, false)).toMatchObject(rejected);
  await change(version.root, `/versions/${version.id}`, {}, "DELETE");
  expect(await f.upload(switched, 1, false)).toMatchObject(rejected);
  await change(version.root, `/versions/${version.id}/restore`, {}, "POST");
  expect((await f.upload(compatible, 1)).status).toBe(200);
  // internal 还没有保留数据，允许换包，但旧代次不能再为它创建无文件权限的草稿。
  const stale = await request(app, root, { cookie, body: { name: "旧草稿", key: crypto.randomUUID(), definition: definition("internal") } });
  expect(stale.status).toBe(409);
  expect((await stale.json()).error.code).toBe("EXTENSION_RESOURCE_STALE");
  const [upgraded] = await restart();
  await change(version.root, "/draft", { name: "文件", definition: definition("docs", upgraded.generation) }, "PUT");
  const latest = await change(version.root, "/publish", {}, "POST");
  const rpc = (versionId: string, name: string) => request(app, `/api/v1/runtime/extension-resources/${versionId}`, {
    bearer: "A", headers: { Accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } },
  });
  await api(root, { name: "内部", key: crypto.randomUUID(), definition: definition("internal", upgraded.generation) });
  const other = await api(root, { name: "新键", key: crypto.randomUUID(), definition: definition("extra", upgraded.generation) });
  const added = await change(`${root}/${other.id}`, "/publish", {}, "POST");
  expect((await rpc(added.id, "extra")).status).toBe(403);
  expect(await f.host.call(`${base}/scope/selection`, "PUT", { digest: originalDigest, revision: 2 })).toMatchObject(rejected);
  expect((await (await rpc(latest.id, "docs")).json()).result.content[0].text).toBe("files");
  f.permissions["extension.uninstall"] = "all";
  expect((await f.host.call(`${base}/scope/selection`, "PUT", { digest: null, revision: 2 })).status).toBe(200);
  await restart();
  expect((await f.host.call(`${base}/${id}/uninstall`, "POST", { revision: 3 })).status).toBe(200);
  expect(await f.upload(first, 4, false)).toMatchObject(rejected);
  expect(await f.upload(compatible, 4)).toMatchObject({ status: 200, data: { id } });
  await restart();
  expect((await rpc(latest.id, "docs")).status).toBe(200);
  expect((await rpc(added.id, "extra")).status).toBe(403);
  await change(`${root}/${other.id}`, "/organizations", { organizationIds: null });
  expect((await rpc(added.id, "extra")).status).toBe(200);
}, 30_000);

test.skipIf(!url)("MCP 只读空间：一个工具按目录查询、分别签票，表单、其他工作台和撤权后不能取文件", async () => {
  await using f = await packageHost();
  const result = await f.upload(pack({ key: "library", name: "组件库", version: "1.0.0",
    capabilities: { storage: { components: { permissions: ["read", "write", "delete"] },
      internal: { permissions: ["read", "write"] } } },
    contributes: {
      operations: ["components", "internal"].map(space => ({ key: space,
        method: "POST" as const, storage: { space }, output: z.strictObject({}) })),
      resources: [{ key: "catalog", title: "组件", protocol: 1, fields: {}, inputs: { name: "名称" },
        tool: "lookup", description: "查询组件", storage: { space: "components", readAll: true } }],
    } }, `export function activate(){return {handlers:{
      components:async({storage})=>{
        await storage.write('git/2.47','first');await storage.write('git/2.48','second');
        await storage.write('jq/1.8','third');return {};
      },
      internal:async({storage})=>{await storage.write('git/secret','private');return {}},
    },resources:{catalog:async({storage,input})=>{
      if (!storage) return 'form';
      if (storage.write || storage.delete || storage.createUploadTicket) throw Error();
      const paths = (await storage.list(input.name)).sort();
      return JSON.stringify(await Promise.all(paths.map(async path=>({path, size:(await storage.stat(path)).size,
        text:await storage.read(path), bytes:(await storage.readBytes(path)).length,
        ticket:await storage.createDownloadTicket(path)}))));
    }}}}`));
  expect(result.status, result.text).toBe(200);
  await f.host.close();
  f.host = await f.boot();
  const [{ installationId, generation }] = await f.host.registry();
  for (const op of ["components", "internal"]) {
    const saved = await f.host.call(`/api/v1/extensions/${installationId}/operations/${op}`, "POST", {}, { "X-Mothership-Generation": generation });
    expect(saved.status, saved.text).toBe(200);
  }
  const { scope, resources, app, request, publish, change } = await resourceDownloads(f);
  const version = await publish("/api/extension-resources", { type: "library.catalog", generation, installationId, values: {} });
  expect(await resources.run(scope, version.resourceId, version.id, { name: "git" }, AbortSignal.timeout(3000), crypto.randomUUID()))
    .toEqual({ text: "form" });
  const rpc = (name?: string) => request(app, `/api/v1/runtime/extension-resources/${version.id}`, {
    bearer: "A", headers: { Accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: name ? "tools/call" : "tools/list", params: name ? { name: "lookup", arguments: { name } } : {} },
  });
  expect((await (await rpc()).json()).result.tools).toEqual([expect.objectContaining({ name: "lookup" })]);
  const lookup = async (name: string) => JSON.parse((await (await rpc(name)).json()).result.content[0].text);
  const matches = await lookup("git");
  expect(matches).toMatchObject([{ path: "git/2.47", size: 5, bytes: 5, text: "first" }, { path: "git/2.48", size: 6, bytes: 6, text: "second" }]);
  expect(matches).toHaveLength(2);
  expect(await lookup("jq")).toMatchObject([{ path: "jq/1.8" }]);
  expect(await lookup("unknown")).toEqual([]);
  expect((await (await rpc("../internal")).json()).error.code).toBe(-32603);
  for (const { text, ticket } of matches) {
    expect(await (await request(app, ticket.url, { bearer: "A" })).text()).toBe(text);
    expect((await request(app, ticket.url, { bearer: "B" })).status).toBe(403);
  }
  await change(version.root, "/organizations", { organizationIds: [], userIds: [] });
  expect((await rpc("git")).status).toBe(403);
  for (const { ticket } of matches) expect((await request(app, ticket.url, { bearer: "A" })).status).toBe(403);
}, 15_000);

test.skipIf(!url)("MCP 文件票据：绑定工作台、组织成员、Agent 和资源版本，每次下载重验权限", async () => {
  await using f = await packageHost();
  const { upload, put, type, get } = await transferHost(f, {
    async chat() { throw Error("unexpected"); }, stream() { throw Error("unexpected"); }, async uninstall() {},
  });
  expect((await put((await upload(8)).data.url, "approved")).status).toBe(200);
  const { identity, cookie, request, scope, signInMember, bindings, app, publish, change } = await resourceDownloads(f);
  const member = (await identity.actor(new Headers({ cookie: await signInMember() })))!;
  const other = await enterpriseFixture(f.db);
  const invitation = await request(identity.plugin, `/api/organizations/${scope.organizationId}/invitations`, {
    cookie, body: { email: `peer-${crypto.randomUUID()}@example.test`, role: "member" },
  });
  const peer = await request(identity.plugin, "/api/invitations/accept", {
    body: { token: (await invitation.json()).token, name: "Peer", password: "peer integration password" },
  });
  expect(peer.ok).toBe(true);
  bindings.set("Bearer C", { instance: "three", scope: other.scope });
  bindings.set("Bearer D", { instance: "four", scope: { ...scope, memberId: (await peer.json()).id } });
  const definition = { type: "archives.file", generation: type.generation, installationId: type.installationId };
  const version = await publish("/api/extension-resources", { ...definition, values: { path: "approved" } });
  const second = await publish("/api/extension-resources", { ...definition, values: { path: "private" } });
  const agent = await publish("/api/agents", { description: "下载", instructions: "下载", extensionResources: [version.resourceId] });
  const pin = (id?: string): Record<string, string> => id ? { "X-Mothership-Agent-Version": id } : {};
  const rpc = (bearer: string, id?: string) => request(app, `/api/v1/runtime/extension-resources/${version.id}`, {
    bearer, headers: { Accept: "application/json, text/event-stream", ...pin(id) },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "download", arguments: { query: "private" } } },
  });
  async function issue(bearer: string, id?: string) {
    const result = await (await rpc(bearer, id)).json();
    const text = result.result.content[0].text;
    expect(text).not.toContain("approved");
    expect(JSON.parse(text).file).toEqual({ size: 8 });
    return JSON.parse(text).ticket.url as string;
  }
  const download = (link: string, bearer?: string, id?: string) => request(app, link, { bearer, headers: { Range: "bytes=0-2", ...pin(id) } });
  const link = await issue("A");
  await f.db.insert(extensionBudget).values({ installationId: type.installationId, paused: true, budget: "10",
    periodStart: sql`date_trunc('month', now(), 'Asia/Shanghai')` });
  expect((await rpc("A")).status).toBe(200);
  expect(await (await download(link, "A")).text()).toBe("approved");
  expect((await download(link)).status).toBe(403);
  for (const user of ["B", "C", "D"]) {
    expect((await download(link, user)).status).toBe(403);
    expect(await (await download(await issue(user), user)).text()).toBe("approved");
  }
  expect((await download(link.replace(version.id, second.id), "A")).status).toBe(403);
  expect((await download(link.replace(/[^/]+$/, crypto.randomUUID()), "A")).status).toBe(403);
  const consoleLink = (await get("download")).data.url;
  expect((await download(link.replace(/[^/]+$/, consoleLink.split("?")[0].split("/").pop()), "A")).status).toBe(403);
  const pinned = await issue("A", agent.id);
  expect((await download(link, "A", agent.id)).status).toBe(403);
  expect((await download(pinned, "A")).status).toBe(403);
  expect(await (await download(pinned, "A", agent.id)).text()).toBe("approved");
  await change(agent.root, "/enabled", { enabled: false });
  expect((await rpc("A", agent.id)).status).toBe(403);
  expect((await download(pinned, "A", agent.id)).status).toBe(403);
  bindings.delete("Bearer A");
  expect((await download(link, "A")).status).toBe(403);
  bindings.set("Bearer A", { instance: "new-generation", scope });
  expect((await download(link, "A")).status).toBe(403);
  const renewed = await issue("A");
  await change(version.root, "/organizations", { organizationIds: [], userIds: [] });
  expect((await download(renewed, "A")).status).toBe(403);
  expect((await rpc("A")).status).toBe(403);
  await change(version.root, "/organizations", { organizationIds: [], userIds: [member.userId] });
  const restored = await issue("A");
  await change(version.root, `/versions/${version.id}`, {}, "DELETE");
  expect((await download(restored, "A")).status).toBe(403);
  await change(version.root, `/versions/${version.id}/restore`, {}, "POST");
  const active = await issue("A");
  const read = f.objectStore.read;
  f.objectStore.read = async () => { throw new ObjectStoreError("unavailable", "offline"); };
  expect((await download(active, "A")).status).toBe(503);
  f.objectStore.read = read;
  const unread = await download(active, "A");
  const started = Promise.withResolvers<void>();
  f.objectStore.read = async (_, signal) => {
    started.resolve();
    await new Promise(resolve => signal!.addEventListener("abort", resolve, { once: true }));
    throw new ObjectStoreError("unavailable", "canceled");
  };
  const slow = download(active, "A");
  await started.promise;
  expect((await f.host.call(`${base}/${type.packageKey}/selection`, "PUT", { digest: null, revision: 1 })).status).toBe(200);
  expect((await slow).status).toBe(403);
  await expect(unread.text()).rejects.toThrow();
  expect((await download(active, "A")).status).toBe(403);
}, 30_000);

async function fileOperations(f: Awaited<ReturnType<typeof packageHost>>) {
  const bytes = pack({ key: "late", name: "文件", version: "1.0.0",
    capabilities: { storage: { default: { permissions: ["read", "write", "delete"] } } },
    contributes: { operations: [{ key: "file", method: "POST", storage: { space: "default" }, input: z.strictObject({ action: z.string() }),
      output: z.strictObject({ value: z.string(), exists: z.boolean(), paths: z.string() }) }] } },
    `export function activate(){return {handlers:{async file({storage,input:{action}}){
      if(action==='delete') await storage.delete('x');
      else if(action!=='read') await storage.write('x',action);
      return {value:await storage.read('x')??'missing',exists:(await storage.stat('x'))!==null,paths:(await storage.list()).join(',')};
    }}}}`);
  const { id } = (await f.upload(bytes)).data;
  const legacy = `console-extension-data/${id}/x`;
  f.objects.set(legacy, Buffer.from("legacy"));
  const status = async () => (await f.host.call(base)).data.items[0];
  const file = async (action: string) => f.host.call(`/api/v1/extensions/${id}/operations/file`, "POST", { action },
    { "X-Mothership-Generation": (await status()).generation });
  await f.host.close();
  f.host = await f.boot();
  expect((await file("read")).data).toEqual({ value: "missing", exists: false, paths: "" });
  expect((await file("initial")).data).toEqual({ value: "initial", exists: true, paths: "x" });
  expect(f.objects.has(legacy)).toBe(true);
  return { file, status };
}

test.skipIf(!url)("并发覆盖索引对象时 GET、HEAD 跟随新指针，真实删除仍返回缺失", async () => {
  await using f = await packageHost();
  const { file } = await fileOperations(f);
  const store = f.objectStore;
  const { read, head } = store;
  // 两个读请求分别停在 GET 和 HEAD，等另一请求发布并删除旧对象后再继续。
  for (const action of ["first", "second", "delete"]) {
    const getSent = Promise.withResolvers<void>(), headSent = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    store.read = async name => {
      store.read = read;
      getSent.resolve();
      await release.promise;
      return read(name);
    };
    const reading = file("read");
    await getSent.promise;
    store.head = async name => {
      store.head = head;
      headSent.resolve();
      await release.promise;
      return head(name);
    };
    const checking = file("read");
    await headSent.promise;
    try { expect((await file(action)).status).toBe(200); }
    finally { release.resolve(); }
    expect((await reading).data.value).toBe(action === "delete" ? "missing" : action);
    expect((await checking).data.exists).toBe(action !== "delete");
  }
});

test.skipIf(!url)("旧代次 PUT 取消后才落盘、DELETE 延迟到新代次完成，均不能改写已发布文件", async () => {
  await using f = await packageHost();
  const { file, status } = await fileOperations(f);
  const store = f.objectStore, put = store.put, remove = store.delete;
  let delayedDelete!: () => Promise<void>, delayedPut!: () => Promise<void>;
  store.delete = async key => {
    delayedDelete = () => remove(key);
    throw Error("lost delete response");
  };
  expect((await file("delete")).data).toEqual({ value: "missing", exists: false, paths: "" });
  store.delete = remove;
  const sent = Promise.withResolvers<void>();
  store.put = async (key, body, options) => {
    delayedPut = async () => { await put(key, body, options); };
    sent.resolve();
    await new Promise(resolve => options.signal!.addEventListener("abort", resolve, { once: true }));
    throw Error("lost put response");
  };
  const pending = file("old");
  await sent.promise;
  const initial = await status();
  const select = (revision: number, digest: string | null) => f.host.call(`${base}/late/selection`, "PUT", { revision, digest });
  expect((await select(1, null)).status).toBe(200);
  expect((await pending).status).not.toBe(200);
  store.put = put;
  await f.host.close();
  f.host = await f.boot();
  expect((await select(2, initial.running)).status).toBe(200);
  await f.host.close();
  f.host = await f.boot();
  expect((await file("new")).data.value).toBe("new");
  await delayedDelete();
  await delayedPut();
  expect((await file("read")).data).toEqual({ value: "new", exists: true, paths: "x" });
  expect((await file("delete")).data).toEqual({ value: "missing", exists: false, paths: "" });
});

test.skipIf(!url)("停用与清理分开提交，重启保留失败并阻止重选；只接受当前修订的授权重试", async () => {
  await using fixture = await packageHost();
  const bytes = await example("langfuse");
  const { id } = (await fixture.upload(bytes)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const status = async () => (await fixture.host.call(base)).data.items[0];
  const original = await status();
  const select = (revision: number, digest: string | null) => fixture.host.call(`${base}/${original.key}/selection`, "PUT", { revision, digest });
  const retry = (revision: number) => fixture.host.call(`${base}/${id}/cleanup-retries`, "POST", { revision });
  // 只阻止最后一笔清理回执，模拟停用成功但清理结果暂时无法落库。
  await fixture.db.execute(sql`alter table console_extension add constraint hold_cleanup
    check (desired is not null or runtime_cleanup is not null)`);
  const disabled = await Promise.all([select(1, null), select(1, null)]);
  expect(disabled.map(r => r.data.revision)).toEqual([2, 2]);
  const deadline = performance.now() + 2000;
  while (!(await status()).runtimeCleanup?.failure && performance.now() < deadline) await Bun.sleep(10);
  expect(await status()).toMatchObject({ desired: null, generation: null, runtimeCleanup: { failure: "database", retries: 0 } });
  const blocked = { status: 409, error: { code: "EXTENSION_RUNTIME_CLEANUP_PENDING" } };
  expect(await select(2, original.running)).toMatchObject(blocked);
  expect(await fixture.upload(bytes, 2, false)).toMatchObject(blocked);
  expect(await retry(2)).toMatchObject({ status: 403, error: { code: "PERMISSION_DENIED" } });
  fixture.permissions["extension.restart"] = "all";
  expect(await retry(2)).toMatchObject({ status: 200, data: {
    id, revision: 2, pending: true, code: "EXTENSION_CLEANUP_RECORD_FAILED",
  } });
  await fixture.host.close();
  await fixture.db.execute(sql`alter table console_extension drop constraint hold_cleanup`);
  fixture.host = await fixture.boot();
  expect(await status()).toMatchObject({ running: null, runtimeCleanup: { failure: "database" } });
  fixture.permissions["extension.uninstall"] = "all";
  expect(await fixture.host.call(`${base}/${id}/uninstall`, "POST", { revision: 2 })).toMatchObject(blocked);
  expect(await retry(-1)).toMatchObject({ status: 422, error: { code: "EXTENSION_CLEANUP_RETRY_INVALID" } });
  expect(await retry(1)).toMatchObject({ status: 409, error: { code: "EXTENSION_STATE_CHANGED" } });
  expect((await retry(2)).data).toEqual({ id, revision: 2, pending: false });
  expect((await status()).runtimeCleanup).toBeUndefined();
  expect((await select(2, original.running)).status).toBe(200);
  expect(await retry(2)).toMatchObject({ status: 409, error: { code: "EXTENSION_STATE_CHANGED" } });
  await fixture.host.close();
  fixture.host = await fixture.boot();
  expect((await status()).worker).toBe("running");
  expect((await status()).generation).not.toBe(original.generation);
});

test.skipIf(!url)("不符合当前契约的格式 2 历史包不可选，直接回退不改变运行版本和修订", async () => {
  await using fixture = await packageHost();
  const { manifest } = unpack(await example("langfuse", "2.0.0"));
  const { key, version } = manifest;
  const digest = "b".repeat(64);
  const historical = { ...manifest, host: "^2" };
  await fixture.upload(await example("langfuse", "2.1.0"));
  await fixture.host.close();
  fixture.host = await fixture.boot();
  await fixture.db.insert(artifact).values({ key, version, digest, manifest: historical });
  const status = async () => (await fixture.host.call(base)).data.items[0];
  const { revision, desired, running, generation } = await status();
  expect(running).toBeTruthy();
  expect((await status()).history[0]).not.toHaveProperty("manifest");
  const result = await fixture.host.call(`${base}/${key}/selection`, "PUT", { revision, digest });
  expect(result).toMatchObject({ status: 422, error: { code: "EXTENSION_SDK_ARCHIVE_FORMAT" } });
  expect(await status()).toMatchObject({ revision, desired, running, generation,
    history: [{ digest, available: false }, { digest: running, available: true }] });
  // 升级时数据库可能已选中旧摘要，不能由幂等分支把不支持的包报告为成功。
  await fixture.db.update(installation).set({ desired: digest, running: null, generation: null });
  expect(await fixture.host.call(`${base}/${key}/selection`, "PUT", { revision, digest }))
    .toMatchObject({ status: 422, error: { code: "EXTENSION_SDK_ARCHIVE_FORMAT" } });
  expect(await status()).toMatchObject({ revision, desired: digest, running: null });
});

test.skipIf(!url)("稳定版格式 1 的历史包不能重选或新增模型授权", async () => {
  await using fixture = await packageHost();
  const key = "legacy-server", digest = "a".repeat(64);
  const [row] = await fixture.db.insert(installation).values({ key, revision: 1 }).returning();
  const manifest = { format: 1, key, version: "1.0.0", sdk: "^1", requires: ["models"], config: {},
    operations: [{ key: "ask", method: "POST", requires: [], input: {}, output: {} }], pages: [], slots: [], resources: [] };
  await fixture.db.execute(sql`insert into console_extension_artifact (key, version, digest, manifest)
    values (${key}, ${manifest.version}, ${digest}, ${JSON.stringify(manifest)}::jsonb)`);
  const result = await fixture.host.call(`${base}/${key}/selection`, "PUT", { revision: 1, digest });
  expect(result).toMatchObject({ status: 422, error: { code: "EXTENSION_SDK_ARCHIVE_FORMAT" } });
  expect(await modelInstallations(fixture.db, [row.id])).toMatchObject([
    { id: row.id, key, installationRevision: 1, installed: false, active: false },
  ]);
  expect((await fixture.host.call(base)).data.items[0]).toMatchObject({ desired: null, history: [{ available: false }] });
});

test.skipIf(!url)("组织和个人配置在预检、确认和等待切版时均须兼容目标版本", async () => {
  await using fixture = await packageHost();
  const build = (version: string, max: number) => pack({
    key: "limits", name: "限额", version,
    config: {
      personal: { title: "个人", type: "number", scope: "user", max },
      shared: { title: "组织", type: "number", scope: "organization", max },
      limit: { title: "平台", type: "number", max },
    },
    contributes: { pages: [{ key: "home", title: "限额", access: "authenticated" }] },
  }, undefined, "export function register(){}");
  await fixture.upload(build("1.0.0", 10));
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const [item] = (await fixture.catalog()).data;
  const url = `/api/v1/extensions/${item.id}`;
  const headers = { "X-Mothership-Generation": item.generation };
  const candidate = build("2.0.0", 5);
  const preview = () => fixture.upload(candidate, 1, false);
  const team = "organization?organizationId=" + fixture.team;
  const save = (scope: string, revision: number, value: number) => fixture.host.call(url + "/configurations/" + scope, "PUT",
    { revision, values: scope === team ? { shared: value } : { personal: value } }, headers);
  const before = await preview();
  expect(before.status).toBe(200);
  expect((await save(team, 0, 10)).status).toBe(200);
  expect((await preview()).status).toBe(409);
  // 跳过第二次预检，用旧预览的摘要确认，不能绕过安装锁内的检查。
  const form = new FormData();
  form.set("file", new File([Buffer.from(candidate)], "limits.zip"));
  form.set("digest", before.data.digest);
  form.set("revision", "1");
  expect((await fixture.host.call(base + "/packages", "POST", form)).status).toBe(409);
  expect((await save(team, 1, 5)).status).toBe(200);
  fixture.session.account = "another";
  expect((await save("user", 0, 10)).status).toBe(200);
  fixture.session.account = "owner";
  expect((await preview()).status).toBe(409);
  fixture.session.account = "another";
  expect((await save("user", 1, 4)).status).toBe(200);
  fixture.session.account = "owner";
  expect((await fixture.upload(candidate, 1)).status).toBe(200);
  expect((await save(team, 2, 10)).status).toBe(409);
  expect((await save("user", 0, 10)).status).toBe(409);
  expect((await fixture.host.call(url + "/configurations/platform", "PUT", { revision: 0, values: { limit: 10 } }, headers)).status).toBe(409);
  expect((await save(team, 2, 3)).data.revision).toBe(3);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const [active] = (await fixture.catalog()).data;
  expect(active.digest).toBe(before.data.digest);
  const saved = await fixture.host.call(url + "/configurations/" + team, "GET", undefined, { "X-Mothership-Generation": active.generation });
  expect(saved.data.values).toEqual({ shared: 3 });
}, 15000);

test.skipIf(!url)("任务和操作按调用绑定配置与密钥，同一修订写入后新调用读取新值", async () => {
  await using fixture = await packageHost();
  const bytes = pack({ key: "rotation", name: "轮换", version: "1.0.0",
    config: { endpoint: { title: "地址", type: "string" }, token: { title: "凭据", type: "secret" } },
    contributes: { pages: [{ key: "home", title: "轮换" }],
      schedules: [{ key: "daily", title: "轮换", cron: "0 8 * * *" }],
      operations: [
        { key: "ready", method: "GET", output: z.strictObject({}) },
        { key: "finish", method: "POST", output: z.strictObject({}) },
        { key: "rotate", method: "POST", output: z.strictObject({ consistent: z.boolean() }) },
        { key: "read", method: "GET", output: z.strictObject({ current: z.boolean() }) },
      ] },
  }, `export function activate(){
    const started = Promise.withResolvers(), rotating = Promise.withResolvers(), changed = Promise.withResolvers();
    return { schedules: { async daily({config,secrets}) {
      const {values} = await config.read();
      started.resolve(); await changed.promise;
      if(values.endpoint !== 'old' || await secrets.get('token') !== 'previous') throw Error('混用修订');
    } }, handlers: {
      async rotate({config,secrets}) {
        const {revision,values} = await config.read();
        rotating.resolve(); await changed.promise;
        return {consistent:values.endpoint==='old' && await secrets.get('token')==='previous' && revision===1};
      },
      async ready(){await started.promise;await rotating.promise;return {}},
      finish(){changed.resolve();return {}},
      async read({config,secrets}) {return {current:(await config.read()).values.endpoint==='new' && await secrets.get('token')==='next'}}
    }}
  }`, "export function register(){}");
  const { id } = (await fixture.upload(bytes)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const headers = { "X-Mothership-Generation": (await fixture.catalog()).data[0].generation };
  const path = "/api/v1/extensions/" + id;
  expect((await fixture.host.call(path + "/configurations/platform", "PUT", {
    revision: 0, values: { endpoint: "old", token: "previous" },
  }, headers)).status).toBe(200);
  const [provider] = await fixture.host.schedules();
  const [, rotation] = await Promise.all([
    provider.tasks[0].execute({ trigger: "scheduled", runId: crypto.randomUUID(), scheduledAt: new Date().toISOString(), signal: AbortSignal.timeout(3000) }),
    fixture.host.call(path + "/operations/rotate", "POST", {}, headers),
    (async () => {
      try {
        expect((await fixture.host.call(path + "/operations/ready", "GET", undefined, headers)).status).toBe(200);
        expect((await fixture.host.call(path + "/configurations/platform", "PUT", {
          revision: 1, values: { endpoint: "new", token: "next" },
        }, headers)).status).toBe(200);
      } finally { await fixture.host.call(path + "/operations/finish", "POST", {}, headers); }
    })(),
  ]);
  expect(rotation.data).toEqual({ consistent: true });
  expect((await fixture.host.call(path + "/operations/read", "GET", undefined, headers)).data).toEqual({ current: true });
});

test.skipIf(!url)("配置隔离、修订、密钥脱敏、即时生效和非法输出", async () => {
  await using fixture = await packageHost();
  const { session, team, permissions, boot, upload, catalog } = fixture;
  const scoped = pack(defineExtension({ key: "scoped", name: "配置", version: "1.0.0",
    config: {
      region: { title: "区域", type: "select", options: ["a", "b"], default: "a" },
      token: { title: "密钥", type: "secret", required: true },
      size: { title: "大小", type: "number", min: 1 },
      flags: { title: "选项", type: "multiSelect", options: ["x", "y"] },
      defaults: { title: "默认", type: "multiSelect", options: ["x", "y"], default: ["y"] },
      data: { title: "选项", type: "json" },
      nickname: { title: "姓名", type: "string", scope: "user" },
      shared: { title: "共享", type: "boolean", scope: "organization" },
    }, contributes: { pages: [{ key: "home", title: "配置", access: "authenticated" }], operations: [
      { key: "read", method: "GET", output: z.strictObject({ region: z.string(), size: z.number() }) },
      { key: "invalid", method: "GET", output: z.strictObject({ answer: z.string() }) },
      { key: "change", method: "POST", output: z.strictObject({}) },
    ] },
  }), `export function activate(){return {handlers:{
    async read({config}){const {region,size}=(await config.read()).values;return {region,size}}, invalid(){return {answer:1}},
    async change({config}) {
      const {values} = await config.read();
      values.flags.push("x"); values.defaults.push("x"); values.data.nested.value = 0;
      if ("update" in config) throw Error("unexpected config writer"); return {};
    }
  }}}`, "export function register(){}");
  const preview = await upload(scoped, 0, false);
  expect(preview.data.contracts.operations.read.output.required).toContain("region");
  expect((await fixture.host.call(base)).data.items).toEqual([]);
  const scopedId = (await upload(scoped)).data.id;
  await fixture.host.close();
  fixture.host = await boot();
  const configBase = "/api/v1/extensions/" + scopedId;
  const generation = async () => ({ "X-Mothership-Generation": (await catalog()).data[0].generation });
  const first = await generation();
  const form = (scope: string, values?: object, revision = 0) => fixture.host.call(configBase + "/configurations/" + scope,
    values ? "PUT" : "GET", values ? { revision, values } : undefined, first);
  const teamScope = "organization?organizationId=" + team;
  expect((await form(teamScope, { shared: true })).status).toBe(200);
  expect((await form("organization?organizationId=" + crypto.randomUUID())).status).toBe(403);
  session.teamAdmin = false;
  expect((await form(teamScope)).status).toBe(403);
  expect((await form("user", { nickname: "私有" })).status).toBe(200);
  expect((await form("user?userId=another")).status).toBe(422);
  expect((await form("user", { shared: true }, 1)).status).toBe(422);
  session.account = "another";
  expect((await form("user")).data).toMatchObject({ revision: 0, values: {} });
  expect((await form("user", { nickname: "其他" })).status).toBe(200);
  session.account = "owner";
  expect((await form("user")).data.values).toEqual({ nickname: "私有" });
  delete permissions["extension.configure"];
  expect((await form("platform")).status).toBe(403);
  permissions["extension.configure"] = "all";
  for (const bad of [{ size: 0 }, { data: [{ token: "opaque" }] }, { flags: ["x", "x"] }, { region: "c" }]) {
    const invalid = await form("platform", { token: "opaque", ...bad });
    expect(invalid.error).toMatchObject({ code: "EXTENSION_CONFIG_INVALID",
      details: { params: { location: "config." + Object.keys(bad)[0] } } });
    expect(invalid.text).not.toContain("opaque");
  }
  expect((await form("platform", { size: 1 })).status).toBe(422);
  expect((await form("platform", { size: 2, region: "b", token: "opaque", flags: ["x"], data: { nested: { value: 1 } } })).status).toBe(200);
  expect((await form("platform", { size: 3 })).status).toBe(409);
  expect((await fixture.host.call(configBase + "/operations/change", "POST", {}, first)).status).toBe(200);
  expect((await form("platform", { size: 4 }, 1)).status).toBe(200);
  const saved = await form("platform");
  expect(saved.data.values).toEqual({ size: 4, region: "b", flags: ["x"], defaults: ["y"], data: { nested: { value: 1 } } });
  expect(saved.data).not.toHaveProperty("pending");
  expect(saved.text).not.toContain("opaque");
  const invalidOutput = (await fixture.host.call(configBase + "/operations/invalid", "GET", undefined, first)).error;
  expect(invalidOutput).toMatchObject({ code: "EXTENSION_CONTRACT_INVALID", details: { params: { location: "output.answer" } } });
  expect(invalidOutput.details.location).toBeUndefined();
  expect((await fixture.host.call(configBase + "/operations/read", "GET", undefined, first)).data).toEqual({ region: "b", size: 4 });
  await fixture.host.close();
  fixture.host = await boot();
  expect((await form("user")).status).toBe(409);
  expect((await fixture.host.call(configBase + "/operations/read", "GET", undefined, await generation())).data).toEqual({ region: "b", size: 4 });
}, 15000);

test.skipIf(!url)(
  "offline package review, restart, scoped APIs, rollback, safe boot and generation revocation",
  async () => {
    await using fixture = await packageHost();
    const { session, objects, permissions, boot, upload, catalog } = fixture;
    const original = await example("langfuse");
    session.loggedIn = false;
    expect((await catalog()).status).toBe(401);
    expect((await fixture.host.call(base + "/appearance")).data).toBeNull();
    session.loggedIn = true;
    delete permissions["extension.manage"];
    expect((await upload(original)).status).toBe(403);
    expect((await fixture.host.call(base)).status).toBe(403);
    permissions["extension.manage"] = "all";
    expect((await upload(original, 0, false)).status).toBe(200);
    expect(objects.size).toBe(0);
    expect((await upload(original)).data.revision).toBe(1);
    expect((await upload(original)).data.revision).toBe(1);
    expect((await upload(await example("enterprise"))).status).toBe(200);
    const conflict = pack({ name: "品牌", key: "another-brand", version: "1.0.0", contributes: { appearance: { name: "Other" } } });
    expect((await upload(conflict)).status).toBe(409);
    expect((await catalog()).data).toEqual([]);
    await fixture.host.close();
    fixture.host = await boot();
    const [item] = (await catalog()).data;
    expect(item.key).toBe("acme-langfuse");
    expect(item.slots).toHaveLength(1);
    expect((await fixture.host.call(base + "/appearance")).data.name).toBe("青屿协作");
    const [type] = await fixture.host.registry();
    expect(
      await type.run({ protocol: 1, definition: { template: "v1 {period}" }, input: { period: "2026" }, signal: new AbortController().signal,
        actorId: fixture.session.account, requestId: crypto.randomUUID(),
        async authorize() { expect((await fixture.host.registry())[0].generation).toBe(type.generation); } }),
    ).toBe("v1 2026");
    const prefix = "/api/v1/extensions/" + item.id;
    const asset = prefix + "/assets/" + item.digest;
    expect((await fixture.host.call(asset)).text).toContain("function register");
    delete permissions["knowledge.read"];
    const [settingsOnly] = (await catalog()).data as CatalogItem[];
    expect(settingsOnly.slots).toEqual([]);
    expect(settingsOnly.pages.map(page => page.key)).toEqual(["settings"]);
    permissions["knowledge.read"] = "all";
    const headers = { "X-Mothership-Generation": item.generation };
    const write = (h = headers) =>
      fixture.host.call(prefix + "/configurations/platform", "PUT", { values: { project: "demo", secretKey: "opaque" }, revision: 0 }, h);
    const read = (generation: string) =>
      fixture.host.call(prefix + "/operations/status", "GET", undefined, { "X-Mothership-Generation": generation });
    expect(item.pages[0].customSettings).toBe(true);
    expect((await fixture.host.call(prefix + "/operations/settings", "PUT", {}, headers)).status).toBe(405);
    delete permissions["extension.configure"];
    expect((await write()).status).toBe(403);
    expect((await read(item.generation)).data.configured).toBe(false);
    delete permissions["extension.read"];
    expect((await catalog()).data).toEqual([]);
    expect((await read(item.generation)).status).toBe(403);
    expect((await fixture.host.call(asset)).status).toBe(403);
    permissions["extension.read"] = permissions["extension.configure"] = "all";
    expect((await write({ ...headers, origin: "http://other.test" } as typeof headers)).status).toBe(403);
    expect((await write()).data.revision).toBe(1);
    expect((await write()).status).toBe(409);
    expect((await read(item.generation)).data).toEqual({ project: "demo", configured: true, revision: 1 });
    expect((await fixture.host.call(base)).text).not.toContain("opaque");
    const broken = 'export function activate() { throw Error("opaque") }';
    expect((await upload(await example("langfuse", "1.0.0", broken), 1)).status).toBe(409);
    expect((await upload(await example("langfuse", "1.1.0", broken), 1)).status).toBe(200);
    await fixture.host.close();
    fixture.host = await boot();
    expect((await read(item.generation)).status).toBe(404);
    expect((await catalog()).data).toEqual([]);
    const failed = (await fixture.host.call(base)).data.items.find((i: { id: string }) => i.id === item.id);
    expect(failed.failure).toEqual({ code: "EXTENSION_ACTIVATION_FAILED" });
    expect(failed.running).toBeNull();
    expect(JSON.stringify(failed.failure)).not.toContain("opaque");
    const select = (revision: number, digest: string | null) =>
      fixture.host.call(base + "/acme-langfuse/selection", "PUT", { revision, digest });
    expect((await select(1, item.digest)).status).toBe(409);
    expect((await select(2, item.digest)).status).toBe(200);
    await fixture.host.close();
    fixture.host = await boot();
    expect((await write()).status).toBe(409);
    const [restored] = (await catalog()).data;
    expect((await read(restored.generation)).data.configured).toBe(true);
    expect((await upload(await example("langfuse", "1.2.0"), 3)).status).toBe(200);
    expect((await read(restored.generation)).status).toBe(200);
    await fixture.host.close();
    fixture.host = await boot();
    const [upgraded] = (await catalog()).data;
    expect(upgraded.id).toBe(item.id);
    expect(upgraded.digest).not.toBe(item.digest);
    expect((await read(upgraded.generation)).data.project).toBe("demo");
    expect((await fixture.host.call(asset)).status).toBe(404);
    expect((await select(4, null)).status).toBe(200);
    await fixture.host.close();
    fixture.host = await boot();
    expect((await fixture.host.call(asset)).status).toBe(404);
    expect((await read(restored.generation)).status).toBe(404);
    await fixture.host.close();
    const enterprise = (file: string) => Bun.file(new URL("enterprise/" + file, examples));
    const manifest = (await import("../../../examples/console-extensions/enterprise/extension")).default;
    const groups = [{ key: "analytics", title: "数据分析", order: 300 }];
    const custom = pack(
      {
        ...manifest, version: "1.1.0", locales: { "en-US": { "groups.analytics": "Analytics", "pages.templates": "Templates" } },
        contributes: { ...manifest.contributes, groups,
        pages: [{ key: "templates", title: "自定义模板", requires: ["extension.configure"] }],
        resources: [{ ...manifest.contributes.resources[0], pageKey: "templates", group: "analytics" }] },
      },
      await enterprise("server.mjs").text(),
      "export function register(){}",
    );
    fixture.host = await boot();
    expect((await upload(custom, 1)).status).toBe(200);
    await fixture.host.close();
    fixture.host = await boot();
    expect((await catalog()).data).toEqual([]);
    permissions["extensionResource.read"] = "all";
    const [bound] = (await catalog()).data;
    expect(bound.pages[0].resourceType).toBe("acme-enterprise.report");
    const actor = (await fixture.identity.actor())!;
    const [registered] = await fixture.host.registry(undefined, actor);
    expect(registered?.groups).toEqual([{ ...groups[0], locales: { "en-US": { "groups.analytics": "Analytics" } } }]);
    expect(registered?.pageKey).toBe("templates");
    delete permissions["extension.configure"];
    expect(await fixture.host.registry(undefined, (await fixture.identity.actor())!)).toEqual([]);
    expect((await catalog()).data).toEqual([]);
    expect((await fixture.host.call("/api/v1/extensions/" + bound.id + "/assets/" + bound.digest)).status).toBe(403);

    // 单独发布页签，确保模块下载不能依靠同包其他页面的权限通过。
    const tabs = pack({ name: "页签", key: "observer", version: "1.0.0", contributes: { slots: [
      { at: "knowledge.detail.tabs", key: "status", title: "观测", access: "authenticated" },
      { at: "knowledge.detail.tabs", key: "report", title: "报表", requires: ["extension.configure"] },
    ] } }, undefined, "export function register(){return {slots:{status:()=>null,report:()=>null}}}");
    expect((await upload(tabs)).status).toBe(200);
    await fixture.host.close();
    fixture.host = await boot();
    const [observer] = (await catalog()).data as CatalogItem[];
    expect(observer.slots.map(s => s.key)).toEqual(["status"]);
    const tabAsset = `/api/v1/extensions/${observer.id}/assets/${observer.digest}`;
    expect((await fixture.host.call(tabAsset)).status).toBe(200);
    for (const permission of ["extension.read", "knowledge.read"]) {
      delete permissions[permission];
      expect((await catalog()).data).toEqual([]);
      expect((await fixture.host.call(tabAsset)).status).toBe(403);
      permissions[permission] = "all";
    }
    await fixture.host.close();
    fixture.host = await boot(true);
    expect(await fixture.host.registry()).toEqual([]);
    expect(await fixture.host.appearance()).toBeNull();
    expect((await fixture.host.call(base)).data.safe).toBe(true);
    await fixture.host.close();
    for (const bytes of objects.values()) bytes[0] ^= 1;
    fixture.host = await boot();
    expect(await fixture.host.appearance()).toBeNull();
    expect(await fixture.host.registry()).toEqual([]);
    const tampered = (await fixture.host.call(base)).data.items as { key: string; failure: { code: string } | null }[];
    expect(tampered.find(item => item.key === manifest.key)?.failure).toEqual({ code: "EXTENSION_ARCHIVE_DIGEST_MISMATCH" });
    expect(tampered.find(item => item.key === "observer")?.failure).toEqual({ code: "EXTENSION_ARCHIVE_DIGEST_MISMATCH" });
  },
  15000,
);

test.skipIf(!url)("安装实例隔离文件，重复安装、升级、回退、卸载与兼容重装不替换数据", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const { db } = isolated;
  const { identity, request, cookie, signInMember } = await enterpriseFixture(db);
  const member = await signInMember();
  const deps = { db, identity, secret: crypto.randomUUID(), origin, objectStore: archiveStore(new Map()) };
  let host = createConsoleExtensions(deps);
  await using finish = { [Symbol.asyncDispose]: () => host.close() };
  await host.start();
  let app = createApp(host.plugin);
  async function restart() {
    await host.close();
    host = createConsoleExtensions(deps);
    await host.start();
    app = createApp(host.plugin);
    return (await (await request(app, base + "/catalog", { cookie: member })).json()).data as CatalogItem[];
  }
  function build(key: string, version = "1.0.0", requires = ["storage"]) {
    const storage = requires.length ? { space: "default" } : undefined;
    return pack({ name: key, key, version, capabilities: storage ? { storage: { default: { permissions: ["read", "write", "delete"] } } } : undefined, contributes: {
      pages: [{ key: "home", title: "资料", access: "authenticated" }],
      operations: [
        { key: "save", storage, method: "POST", input: z.strictObject({ text: z.string() }), output: z.strictObject({}) },
        { key: "read", storage, method: "GET", access: "authenticated", output: z.strictObject({ text: z.string(), paths: z.string() }) },
        { key: "erase", storage, method: "GET", access: "authenticated", output: z.strictObject({}) },
      ] } }, `export function activate() {
        const file = "docs/指南.md";
        return { handlers: {
          async save({ storage, input }) { await storage.write(file, input.text); return {}; },
          async read({ storage }) {
            if (!storage) return { text: "未声明", paths: "" };
            return { text: await storage.read(file) ?? "不存在", paths: (await storage.list("docs/")).join(",") };
          },
          async erase({ storage }) { await storage.delete(file); return {}; }
        } };
      }`, "export function register(){ return {pages:{home:()=>null}} }");
  }
  async function install(bytes: Uint8Array, revision: number) {
    const form = new FormData();
    form.set("file", new File([Buffer.from(bytes)], "files.zip"));
    form.set("digest", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    form.set("revision", String(revision));
    const res = await app.handle(new Request(origin + base + "/packages", { method: "POST", headers: { origin, cookie }, body: form }));
    expect(res.status).toBe(200);
    return (await res.json()).data;
  }
  const op = (entry: CatalogItem, key: string, text?: string, session = member) =>
    request(app, `/api/v1/extensions/${entry.id}/operations/${key}`, {
      cookie: session, headers: { "X-Mothership-Generation": entry.generation },
      ...(text !== undefined && { method: "POST", body: { text } }),
    });
  const read = async (entry: CatalogItem) => (await (await op(entry, "read")).json()).data;
  const select = async (revision: number, digest: string | null) =>
    expect((await request(app, base + "/guide/selection", { method: "PUT", cookie, body: { revision, digest } })).status).toBe(200);
  const v1 = build("guide"), v2 = build("guide", "2.0.0");
  const { id } = await install(v1, 0);
  await install(build("other"), 0);
  await install(build("plain", "1.0.0", []), 0);
  const [guide, other, plain] = await restart();
  expect((await op(guide, "save", "越权")).status).toBe(403);
  expect((await op(guide, "save", "原文", cookie)).status).toBe(200);
  expect((await op(guide, "erase")).status).toBe(403);
  expect(await read(other)).toEqual({ text: "不存在", paths: "" });
  expect(await read(plain)).toEqual({ text: "未声明", paths: "" });
  expect((await op(other, "save", "其他插件", cookie)).status).toBe(200);
  expect(await install(v1, 1)).toMatchObject({ id, revision: 1 });
  expect(await install(v2, 1)).toMatchObject({ id, revision: 2 });
  const [upgraded] = await restart();
  expect(await read(upgraded)).toEqual({ text: "原文", paths: "docs/指南.md" });
  expect((await op(guide, "save", "旧代次", cookie)).status).toBe(409);
  expect((await op(upgraded, "save", "更新", cookie)).status).toBe(200);
  await select(2, guide.digest);
  const [rolledBack] = await restart();
  expect((await read(rolledBack)).text).toBe("更新");
  await select(3, null);
  await restart();
  expect((await op(rolledBack, "read")).status).toBe(404);
  expect((await request(app, `${base}/${id}/uninstall`, { cookie, body: { revision: 4 } })).status).toBe(200);
  expect((await install(v2, 5)).id).toBe(id);
  const [restored, sibling] = await restart();
  expect((await read(restored)).text).toBe("更新");
  expect((await read(sibling)).text).toBe("其他插件");
}, 15000);

test.skipIf(!url)("无组织账号、成员和组织管理员直调扩展时按当前会话逐次授权", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const { identity, request, scope, cookie, signInMember } = await enterpriseFixture(isolated.db);
  const member = await signInMember();
  const deps = { db: isolated.db, identity, secret: crypto.randomUUID(), origin, objectStore: archiveStore(new Map()) };
  const installer = createConsoleExtensions(deps);
  await installer.start();
  const app = createApp(installer.plugin);
  const manifest = defineExtension({
    name: "入口", key: "portal", version: "1.0.0", contributes: {
    groups: [{ key: "team", title: "团队" }],
    pages: [{ key: "home", title: "首页", area: "work", access: "authenticated" },
      { key: "team", title: "团队", area: "work", access: "organization", group: "team" },
      { key: "admin", title: "团队管理", access: "organizationAdmin" }, { key: "settings", title: "设置" }],
    slots: [{ key: "help", title: "帮助", at: "header.actions", access: "authenticated" },
      { key: "staff", title: "成员目录", at: "account.menu", access: "organization", requires: ["member.read"] },
      { key: "audit", title: "知识审计", at: "knowledge.detail.tabs", access: "organizationAdmin" }],
    operations: [
      { key: "search", method: "POST", access: "authenticated", input: z.strictObject({ query: z.string() }), output: z.strictObject({ matched: z.boolean() }) },
      { key: "team", method: "GET", access: "organization", output: z.strictObject({ organizationId: z.string(), memberId: z.string() }) },
      { key: "publish", method: "POST", access: "organizationAdmin", output: z.strictObject({ organizationId: z.string() }) },
      { key: "settings", method: "POST", requires: ["extension.configure"], output: z.strictObject({}) },
      { key: "config", method: "GET", access: "authenticated", output: z.strictObject({}) },
      { key: "secret", method: "GET", access: "organization", output: z.strictObject({}) },
      { key: "update", method: "POST", access: "authenticated", output: z.strictObject({}) },
    ],
  } });
  const server = `export function activate() { return { handlers: {
    search: ({input}) => ({matched: input.query === "首页"}),
    team: ({actor}) => ({organizationId: actor.organizationId, memberId: actor.memberId}),
    publish: ({actor}) => ({organizationId: actor.organizationId}), settings: () => ({}),
    config: async ({config}) => { await config.read(); return {}; }, secret: async ({secrets}) => { await secrets.get("token"); return {}; },
    update: ({config}) => { if ("update" in config) throw Error(); return {}; }
  } }; }`;
  const web = await Bun.file(new URL("navigation/web.mjs", examples)).text();
  async function upload(bytes: Uint8Array) {
    const form = new FormData();
    form.set("file", new File([Buffer.from(bytes)], "extension.zip"));
    form.set("digest", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    form.set("revision", "0");
    return app.handle(new Request(origin + base + "/packages", { method: "POST", headers: { origin, cookie }, body: form }));
  }
  try {
    for (const requires of [["model.use"], ["workspace.open"], ["unknown.read"]]) {
      expect((await upload(pack({ ...manifest, contributes: { ...manifest.contributes, pages: [{ ...manifest.contributes.pages[1], requires }] } }, server, web))).status).toBe(422);
    }
    expect((await upload(pack(manifest, server, web))).status).toBe(200);
    expect((await upload(pack({ name: "团队", key: "team-only", version: "1.0.0", contributes: { pages: [
      { key: "team", title: "团队", access: "organization" },
    ] } }, undefined, web))).status).toBe(200);
  } finally { await installer.close(); }
  const host = createConsoleExtensions(deps);
  await using dispose = { [Symbol.asyncDispose]: host.close };
  await host.start();
  const runtime = createApp(host.plugin);
  const org = "?organizationId=" + scope.organizationId;
  const other = "?organizationId=" + (await (await request(identity.plugin, "/api/organizations", { cookie, body: { name: "其他组织" } })).json()).id;
  const catalog = async (suffix: string) => (await (await request(runtime, base + "/catalog" + suffix, { cookie: member })).json()).data as CatalogItem[];
  const [entry, team] = await catalog(org);
  expect(entry.pages.map(p => p.key)).toEqual(["home", "team"]);
  expect(entry.slots.map(s => s.key)).toEqual(["help"]);
  expect(entry.operations.map(op => op.key)).not.toContain("settings");
  const asset = `/api/v1/extensions/${team.id}/assets/${team.digest}`;
  const operations = `/api/v1/extensions/${entry.id}/operations/`;
  const headers = { "X-Mothership-Generation": entry.generation };
  const call = (key: string, suffix = "", body?: object, method?: string) =>
    request(runtime, operations + key + suffix, { cookie: member, headers, body, method });
  expect((await request(runtime, asset + org, { cookie: member })).status).toBe(200);
  expect((await request(runtime, asset + other, { cookie: member })).status).toBe(403);
  expect((await request(runtime, asset + org, { cookie })).status).toBe(403);
  expect((await call("team", other)).status).toBe(403);
  expect((await call("team")).status).toBe(403);
  expect((await call("team", "?organizationId=bad")).status).toBe(422);
  expect((await call("team", org + "&" + other.slice(1))).status).toBe(422);
  expect((await (await call("team", org)).json()).data).toEqual(scope);
  expect((await call("publish", org, {})).status).toBe(403);
  expect((await call("secret", org)).status).toBe(403);
  const memberPath = `/api/organizations/${scope.organizationId}/members/${scope.memberId}`;
  const update = (body: object) => request(identity.plugin, memberPath, { cookie, method: "PATCH", body });
  expect((await update({ role: "admin" })).status).toBe(200);
  const [admin] = await catalog(org);
  expect(admin.pages.map(p => p.key)).toEqual(["home", "team", "admin"]);
  expect(admin.slots.map(s => s.key)).toEqual(["help", "staff"]);
  expect((await (await call("publish", org, {})).json()).data).toEqual({ organizationId: scope.organizationId });
  expect((await call("publish", other, {})).status).toBe(403);
  expect((await call("settings", org, {}, "POST")).status).toBe(403);
  expect((await request(identity.plugin, `/api/organizations/${scope.organizationId}`, { cookie, method: "PATCH", body: { active: false } })).status).toBe(200);
  expect((await call("publish", org, {})).status).toBe(403);
  expect((await call("team", org)).status).toBe(403);
  expect((await request(runtime, asset + org, { cookie: member })).status).toBe(403);
  expect((await catalog(org)).map(c => c.key)).toEqual(["portal"]);
  // 仅注册邀请产生从未加入任何组织的账号，不借用管理员或停用成员的权限。
  const email = `new-${crypto.randomUUID()}@example.test`, password = crypto.randomUUID();
  const invitation = await request(identity.plugin, "/api/invitations", { cookie, body: { email } });
  const { token } = await invitation.json();
  expect((await request(identity.plugin, "/api/invitations/accept", { body: { token, name: "新用户", password } })).status).toBe(200);
  const login = await request(identity.plugin, "/api/auth/sign-in/email", { body: { email, password } });
  const personalCookie = login.headers.getSetCookie().map(v => v.split(";")[0]).join("; ");
  expect(await (await request(identity.plugin, "/api/organizations", { cookie: personalCookie })).json()).toEqual([]);
  const [personal] = (await (await request(runtime, base + "/catalog", { cookie: personalCookie })).json()).data as CatalogItem[];
  expect(personal.pages.map(page => page.key)).toEqual(["home"]);
  expect(personal.groups).toEqual([]);
  expect((await request(runtime, `/api/v1/extensions/${personal.id}/assets/${personal.digest}`, { cookie: personalCookie })).status).toBe(200);
  expect((await request(runtime, operations + "settings", { cookie: personalCookie, headers, body: {}, method: "POST" })).status).toBe(403);
  expect((await request(runtime, operations + "publish" + other, { cookie: personalCookie, headers, body: {} })).status).toBe(403);
  expect((await call("config")).status).toBe(403);
  expect((await call("update", "", {})).status).toBe(200);
  expect((await call("settings", "", {}, "POST")).status).toBe(403);
  const body = { query: "首页" };
  expect((await (await request(runtime, operations + "search", { cookie: personalCookie, headers, body })).json()).data).toEqual({ matched: true });
  expect((await call("search", "", { ...body, memberId: scope.memberId })).status).toBe(422);
  expect((await request(runtime, operations + "search", { headers, body })).status).toBe(401);
  expect((await request(runtime, operations + "search", { headers: { ...headers, Origin: "https://other.test" }, cookie: member, body })).status).toBe(403);
}, 15000);

test.skipIf(!url)("同名入口各自声明，Worker 只获得当前操作的能力", async () => {
  await using f = await packageHost();
  const key = "a".repeat(64);
  const output = z.strictObject({ mode: z.string(), files: z.boolean() });

  const operation = { method: "POST" as const, output };
  const result = await f.upload(pack({ key: "modes", name: "能力", version: "1.0.0",
    capabilities: { storage: { docs: { permissions: ["read"] } } },
    contributes: {
      pages: [{ key, title: "页面" }],
      slots: [{ key, title: "挂载", at: "header.actions" }],
      schedules: [{ key, title: "任务", enabled: false, cron: "0 8 * * *" }],
      operations: [
        { ...operation, key, models: true as const },
        { ...operation, key: "live" },
        { ...operation, key: "progress", stream: true },
        { ...operation, key: "files", storage: { space: "docs" } },
        { ...operation, key: "optional", storage: { space: "docs", optional: true } },
      ],
    } }, `const run = ({models,storage}) => ({mode: models?.chat && models.stream ? "both" : "none", files: !!storage});
      export function activate(){return {handlers:{${key}:run,live:run,files:run,optional:run,
        async *progress(ctx){yield run(ctx)}},schedules:{${key}(){}}}}`, "export function register(){}"));
  expect(result.status).toBe(200);
  await f.host.close();
  f.host = await f.boot(false, {
    async chat() { throw Error(); }, stream() { throw Error(); }, async uninstall() {},
  });
  const [item] = (await f.catalog()).data;
  expect(item).not.toHaveProperty("entryStates");
  expect(item.operations[0]).not.toHaveProperty("models");
  const invoke = (key: string) => f.host.call(`/api/v1/extensions/${item.id}/operations/${key}`, "POST", {},
    { "X-Mothership-Generation": item.generation });
  expect((await invoke(key)).data).toEqual({ mode: "both", files: false });
  expect((await invoke("live")).data.mode).toBe("none");
  expect((await invoke("progress/stream")).text).toContain('"mode":"none"');
  expect((await invoke("files")).data.files).toBe(true);

  // 模拟 ZIP 已启动后宿主没有文件后端，避免把归档读取失败误判为可选依赖降级。
  f.host.dependencies.objectStore = null;
  expect((await invoke("files")).error.code).toBe("EXTENSION_STORAGE_UNCONFIGURED");
  expect((await invoke("optional")).data).toEqual({ mode: "none", files: false });
  expect((await invoke(key)).data.mode).toBe("both");
  expect((await f.host.call(base)).data.items[0]).not.toHaveProperty("entryStates");
});

test.skipIf(!url)("模型网关关闭不阻止页面、资源和不使用模型的分支，审计故障不掩盖实际拒绝", async () => {
  await using f = await packageHost();
  const { db } = f;
  const { identity, cookie, request } = await enterpriseFixture(db);
  const page = { key: "home", title: "首页" };
  expect((await f.upload(pack({ key: "plain", name: "浏览", version: "1.0.0", contributes: { pages: [page] } },
    undefined, "export function register(){}"))).status).toBe(200);
  const reader = await f.upload(pack({ key: "reader", name: "阅读", version: "1.0.0",
    contributes: { pages: [page],
      resources: [{ key: "report", title: "报表", tool: "report", protocol: 1, description: "查询", fields: {}, inputs: {} }],
      operations: [{ key: "ask", method: "POST", models: true as const, input: z.strictObject({ run: z.boolean() }), output: z.strictObject({}) }] },
  }, `export function activate(){return {handlers:{async ask({models,input}){
    if(input.run) await models.chat({modelId:crypto.randomUUID(),messages:[{role:"user",content:"你好"}]});
    return {};
  }},resources:{report:({models,services})=>models||services?"unexpected":"ok"}}}`, "export function register(){}"));
  expect(reader.status).toBe(200);
  await f.host.close();
  const secret = crypto.randomUUID();
  const models = createModelsModule({ db, identity, access: async () => null, gateway: null,
    management: { secret, directory: identity.directory, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      runtimeReference: () => null, runtimeScope: async () => null } });
  const host = createConsoleExtensions({ db, identity, secret, origin, objectStore: f.objectStore, models: models.extensions });
  await using close = { [Symbol.asyncDispose]: () => host.close() };
  await host.start();
  const app = createApp(host.plugin);
  const catalog = async (): Promise<CatalogItem[]> => (await (await request(app, base + "/catalog", { cookie })).json()).data;
  // 在隔离库中只让本地模型状态读取失败，安装、身份、权限及目录查询仍使用真实数据。
  await db.execute(sql`alter table ${extensionBudget} rename to unavailable_budgets`);
  const entries = await catalog();
  expect(entries.map(item => item.key)).toEqual(["plain", "reader"]);
  const item = entries[1];
  expect(item).not.toHaveProperty("entryStates");
  const summary = (await (await request(app, base, { cookie })).json()).data;
  expect(summary.items.find((row: { id: string }) => row.id === item.id)).not.toHaveProperty("entryStates");
  const ask = (run: boolean) => request(app, `/api/v1/extensions/${item.id}/operations/ask`, { cookie, body: { run },
    headers: { "X-Mothership-Generation": item.generation } });
  expect((await ask(false)).ok).toBe(true);
  const [resource] = await host.registry();
  expect(await resource.run({ protocol: 1, definition: {}, input: {}, signal: AbortSignal.timeout(2000),
    actorId: "member", requestId: crypto.randomUUID(), async authorize() {} })).toBe("ok");
  await db.execute(sql`alter table unavailable_budgets rename to gateway_extension_budgets`);

  await db.execute(sql`alter table ${extensionEvent} add constraint reject_denial check (action <> 'denied')`);
  const refused = await ask(true);
  expect(refused.status).toBe(503);
  expect((await refused.json()).error.code).toBe("EXTENSION_MODEL_FAILED");
});


test.skipIf(!url)("扩展聊天只用安装授权和独立额度，停用拒绝、卸载撤权，重装不恢复扣费", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const { db } = isolated;
  const { request, identity, cookie, signInMember, scope } = await enterpriseFixture(db);
  const member = await signInMember();
  const secret = crypto.randomUUID();
  const calls: Record<string, unknown>[] = [], keys: Record<string, unknown>[] = [];
  const spend = new Map<string, number>();
  const usageUsers: (string | null)[] = [];
  let deleted = 0, restarts = 0;
  let spendReads = 0;
  let beforeHeaders: { started: () => void; cancelled: () => void; released: () => void } | undefined;
  let restarted = Promise.withResolvers<void>();
  let blockedDelete: Record<"arrived" | "gate" | "done", ReturnType<typeof Promise.withResolvers<void>>> | undefined;
  const streams = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const delta = (content: string) => encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content, reasoning_content: "private" } }] })}\r\n\r\n`);
  const released = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  function settle(index: number) {
    const stream = streams.get(index)!;
    stream.enqueue(delta(index === 1 ? "好".repeat(8192) : "好"));
    stream.enqueue(encoder.encode('data: {"usage":{"prompt_tokens":4,"completion_tokens":3,"total_tokens":7,"prompt_tokens_details":{"cached_tokens":2}}}\n\ndata: [DONE]\n\n'));
    spend.set(String(calls[index].user), (index + 1) * 2);
    stream.close();
  }
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const { pathname, searchParams } = new URL(req.url);
    const user = searchParams.get("user_id");
    if (pathname === "/v2/user/info") {
      spendReads++;

      return Response.json({ user_id: user, spend: spend.get(user!) ?? 0 });
    }
    if (pathname === "/user/update") return Response.json({});
    if (pathname === "/key/generate") {
      keys.push(await req.json() as Record<string, unknown>);
      return Response.json({ key: "sk-temporary" });
    }
    if (pathname === "/key/delete") {
      if (blockedDelete) {
        blockedDelete.arrived.resolve();
        await blockedDelete.gate.promise;
        blockedDelete.done.resolve();
      }
      if (beforeHeaders) {
        beforeHeaders.released();
        return Response.json({});
      }
      released[deleted - 1]?.resolve();
      deleted++;
      return Response.json({});
    }
    if (pathname === "/v1/chat/completions" && req.headers.get("authorization") === "Bearer sk-temporary") {
      const body = await req.json() as Record<string, unknown>;
      if (body.stream && beforeHeaders) {
        beforeHeaders.started();
        await new Promise<void>(resolve => req.signal.addEventListener("abort", () => resolve(), { once: true }));
        beforeHeaders.cancelled();
        return new Response(null, { status: 499 });
      }
      // 账单时间取模型请求开始时刻，不能在用量查询窗口关闭后重新生成。
      calls.push({ ...body, startTime: new Date().toISOString() });
      if (body.stream) {
        const index = calls.length - 1;
        return new Response(new ReadableStream<Uint8Array>({ start(controller) {
          streams.set(index, controller);
          const bytes = delta("你"), cut = bytes.indexOf(0xe4) + 1;
          controller.enqueue(bytes.subarray(0, cut));
          controller.enqueue(bytes.subarray(cut));
        } }), { headers: { "Content-Type": "text/event-stream" } });
      }
      spend.set(String(body.user), (spend.get(String(body.user)) ?? 0) + 2);
      return Response.json({ choices: [{ message: { content: calls.length === 1 ? "答".repeat(8193) : "已回答" } }], debug: "private" });
    }
    if (pathname === "/spend/logs/v2") {
      usageUsers.push(user);
      const data = calls.filter(call => !user || user === call.user).map((call, i) => ({ request_id: String(i),
        user: call.user, model: call.model, spend: 2, prompt_tokens: 4, completion_tokens: 3, startTime: call.startTime }));
      return Response.json({ data, page: 1, page_size: 100, total: data.length, total_is_capped: false });
    }
    return new Response(null, { status: 404 });
  } });
  await using stop = { [Symbol.asyncDispose]: async () => { proxy.stop(true); } };
  const models = createModelsModule({ db, identity, access: async () => null,
    gateway: { baseURL: new URL("/v1/", proxy.url), key: "sk-master-fixture" },
    management: { secret, directory: identity.directory, extensionAudit: recordModelChange, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      runtimeReference: () => null, runtimeScope: async () => null } });
  let dailyPaused = false;
  const deps = { db, identity, secret, origin, models: models.extensions, objectStore: archiveStore(new Map()),
    scheduleEnabled: (_id: string, key: string) => key !== "daily" || !dailyPaused,
    restart: () => { restarts++; restarted.resolve(); } };
  let host = createConsoleExtensions(deps);
  await using finish = { [Symbol.asyncDispose]: () => host.close() };
  await host.start();
  let app = createApp(host.plugin, models.plugin);
  async function restart() {
    await host.close();
    host = createConsoleExtensions(deps);
    await host.start();
    app = createApp(host.plugin, models.plugin);
  }
  const taskModelId = crypto.randomUUID();
  const streamModelId = crypto.randomUUID();
  const bytes = pack({ name: "对话", key: "chat-test", version: "1.0.0",
    capabilities: { storage: { default: { permissions: ["read", "write", "delete"] } } }, contributes: {
    schedules: [{ key: "daily", storage: { space: "default" }, title: "每日摘要", models: true as const, cron: "0 2 * * *" }, { key: "first", title: "只读首段", models: true as const, cron: "0 3 * * *" }],
    pages: [{ key: "home", title: "测试", area: "work", access: "authenticated" }], operations: [
      { key: "ask", models: true as const, method: "POST", access: "authenticated", input: z.strictObject({ id: z.string(), extra: z.boolean() }), output: z.strictObject({ content: z.string() }) },
      { key: "live", models: true as const, method: "POST", stream: true, access: "authenticated", input: z.strictObject({ id: z.string() }), output: z.strictObject({ content: z.string() }) },
      { key: "info", method: "GET", access: "authenticated", output: z.strictObject({ exposed: z.boolean() }) },
    ] } }, `export function activate() { return {handlers:{
      ask: ({models,input}) => models.chat({modelId:input.id,messages:Array.from({length:33}, (_,i)=>({role:"user",content:i ? "你好" : "问".repeat(8193)})),...(input.extra ? {user:"fake"} : {})}),
      async *live({models,input}) {
        yield {content:"开始"};
        yield* models.stream({modelId:input.id,messages:[{role:"user",content:"你好"}]});
      },
      info: ({models}) => ({exposed: !!models})
    }, schedules: { async daily({models,storage,actor}) {
      if (actor) throw Error("不应借用用户身份");
      await storage.write("summary","pending");
      const {content}=await models.chat({modelId:"${taskModelId}",messages:[{role:"user",content:"每日摘要"}]});
      await storage.write("summary",content);
      if (storage.createDownloadTicket || storage.createUploadTicket || !(await storage.stat("summary"))) throw Error("invalid task storage");
    }, async first({models}) {
      for await (const part of models.stream({modelId:"${streamModelId}",messages:[{role:"user",content:"预览"}]})) {
        if (part.content !== "你") throw Error("首段不符");
        return;
      }
      throw Error("没有首段");
    } }} }`, "export function register(){return {pages:{home:()=>null}}}");
  async function install(revision: number) {
    const form = new FormData();
    form.set("file", new File([Buffer.from(bytes)], "extension.zip"));
    form.set("digest", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    form.set("revision", String(revision));
    const response = await app.handle(new Request(origin + base + "/packages", { method: "POST", headers: { origin, cookie }, body: form }));
    expect(response.status).toBe(200);
    return (await response.json()).data.id as string;
  }
  const id = await install(0);
  await restart();
  const catalog = await request(app, base + "/catalog", { cookie: member });
  const headers = { "X-Mothership-Generation": (await catalog.json()).data[0].generation };
  const operations = `/api/v1/extensions/${id}/operations/`;
  const get = async (path: string) => (await (await request(app, "/api/model-gateway/" + path, { cookie })).json()).data;
  const config = { protocol: "openai" as const, baseURL: "https://fixture.invalid", model: "chat", contextWindow: 4096,
    inputCostPerMillion: 1, outputCostPerMillion: 2, supportsTools: false, supportsImages: false };
  const [model] = await db.insert(gatewayModel).values({ id: taskModelId, name: "模型", alias: "sample", apiKey: "sealed", enabled: true,
    config, activeConfig: config, activeRevision: 1 }).returning();
  const ask = (extra = false) => request(app, operations + "ask", { cookie: member, headers, body: { id: model.id, extra } });
  const live = (path = "live/stream", generation = headers, modelId = model.id) => request(app, operations + path, {
    cookie: member, headers: generation, body: { id: modelId },
  });
  expect((await live("live")).status).toBe(404);
  expect((await live("ask/stream")).status).toBe(404);
  expect((await live("live/stream", { "X-Mothership-Generation": "stale" })).status).toBe(409);
  const opened = (await get("models")).extensions[0].installationRevision;
  const openedQuota = (await get("extension-quotas"))[0] as ExtensionQuota;
  const quotaRevision = openedQuota.installationRevision;
  let policyRevision = openedQuota.revision;
  expect(opened).toBe(1);
  expect(quotaRevision).toBe(opened);
  expect(policyRevision).toBe(1);
  const grant = (grantRevision: number, extensionIds?: string[], organizationIds: string[] | null = [], session = cookie,
    revision = opened, modelId = model.id) => request(app, `/api/model-gateway/models/${modelId}/organizations`, {
      cookie: session, method: "PATCH", body: { organizationIds, extensionIds, grantRevision,
        extensionRevisions: extensionIds ? { [id]: revision } : undefined },
    });
  const budgetPath = "/api/model-gateway/extension-quotas/" + id;
  const adjust = (budget: number, paused = false, session = cookie, installationRevision = quotaRevision, revision = policyRevision) =>
    request(app, budgetPath, { cookie: session, method: "PATCH", body: { budget, paused, installationRevision, revision } });
  const resetBudget = (installationRevision: number, revision = policyRevision) =>
    request(app, budgetPath + "/reset", { method: "POST", cookie, body: { installationRevision, revision } });
  async function adjustOK(budget: number, paused = false, session = cookie,
    installationRevision = quotaRevision, revision = policyRevision) {
    const response = await adjust(budget, paused, session, installationRevision, revision);
    expect(response.status).toBe(200);
    const data = (await response.json()).data as ExtensionQuota;
    policyRevision = data.revision;
    return data;
  }
  expect((await (await request(app, operations + "info", { cookie: member, headers })).json()).data).toEqual({ exposed: false });
  const states = async () => (await (await request(app, base + "/catalog", { cookie: member })).json()).data[0];
  const events = (filter = "", session = cookie) => request(app, base + "/" + id + "/events" + filter, { cookie: session });
  expect(await states()).not.toHaveProperty("entryStates");
  const listing = (await (await request(app, base, { cookie })).json()).data.items[0];
  expect(listing.schedules.daily).toBe(true);
  expect((await events("", member)).status).toBe(403);
  expect((await events("?page=0")).status).toBe(422);
  const refusal = await ask();
  expect(refusal.status).toBe(503);
  const rejected = (await (await events("?entry=operations.ask&action=denied")).json()).data.items[0];
  expect(rejected.details).toMatchObject({ trace: refusal.headers.get("X-Request-Id"), entry: "operations.ask", code: "EXTENSION_MODEL_FAILED" });
  expect(JSON.stringify(rejected)).not.toContain("你好");
  expect((await grant(1, [id], [], member)).status).toBe(403);
  expect((await adjust(20, false, member)).status).toBe(403);
  expect((await grant(1, [crypto.randomUUID()])).status).toBe(422);
  expect((await request(app, `/api/model-gateway/models/${model.id}/organizations`, { cookie, method: "PATCH",
    body: { organizationIds: [], extensionIds: [id], grantRevision: 1 } })).status).toBe(422);
  expect((await grant(1, [id])).status).toBe(200);
  expect(await models.workspaceCatalog(scope)).toEqual([]);
  const [provider] = await host.schedules();
  const daily = async () => provider.tasks[0].execute({ trigger: "scheduled", runId: crypto.randomUUID(),
    scheduledAt: new Date().toISOString(), signal: new AbortController().signal });
  expect((await get("extension-quotas"))[0]).toMatchObject({ id, budget: 0, remaining: 0 });
  expect(await provider.tasks[0].admit!(crypto.randomUUID(), undefined, AbortSignal.timeout(2000))).toBe(true);
  expect((await ask()).status).toBe(503);
  // 后续模型调用失败不回滚已经提交的业务写入。
  await expect(daily()).rejects.toMatchObject({ code: "EXTENSION_MODEL_FAILED" });
  const [pendingFile] = await db.select().from(extensionFile);
  const written = await deps.objectStore.read("console-extension-blobs/" + id + "/" + pendingFile.objectId);
  expect(await new Response(written.body).text()).toBe("pending");
  expect((await adjustOK(2, true)).paused).toBe(true);
  expect((await ask()).status).toBe(503);
  expect((await grant(2, [], null)).status).toBe(200);
  await adjustOK(2);
  expect((await ask()).status).toBe(503);
  expect(await (await live()).text()).toContain("event: error");
  expect(await provider.tasks[0].admit!(crypto.randomUUID(), "operator", AbortSignal.timeout(2000))).toBe(true);
  expect(keys).toHaveLength(0);
  expect((await grant(3, [id])).status).toBe(200);
  expect((await grant(4)).status).toBe(200);
  const reads = spendReads;
  expect((await states()).pages.map((p: { key: string }) => p.key)).toEqual(["home"]);
  expect(await states()).toMatchObject({ generation: headers["X-Mothership-Generation"] });
  expect((await (await request(app, base, { cookie })).json()).data.items[0]).not.toHaveProperty("entryStates");
  expect(spendReads).toBe(reads);
  // 目录和本地检查都不能代替网关：消费后仍允许进处理器，但实际调用必须拒绝且不能生成凭据。
  const ledger = "mothership-extension:" + id;
  spend.set(ledger, 2);
  expect(await provider.tasks[0].admit!(crypto.randomUUID(), undefined, AbortSignal.timeout(2000))).toBe(true);
  expect(spendReads).toBe(reads);
  const exhausted = await ask();
  expect(exhausted.status).toBe(503);
  expect((await exhausted.json()).error.code).toBe("EXTENSION_MODEL_FAILED");
  // 网关同步账户和读取实时消费各查一次；操作入口不额外查询。
  expect(spendReads).toBe(reads + 2);
  expect(keys).toHaveLength(0);
  spend.delete(ledger);
  expect((await ask(true)).status).toBe(422);
  const grants = (await (await events("?entry=schedules.daily&action=grant")).json()).data.items;
  expect(grants).toHaveLength(2);
  expect(grants[0]).toMatchObject({ digest: listing.running, details: { modelId: model.id, entries: ["operations.ask", "operations.live", "schedules.daily", "schedules.first"] } });
  expect((await (await events("?action=budget&actor=" + grants[0].actorId)).json()).data.items[0].details).toMatchObject({ budget: 2, paused: false });
  expect((await (await ask()).json()).data).toEqual({ content: "答".repeat(8193) });
  const user = "mothership-extension:" + id;
  expect(keys[0]).toMatchObject({ user_id: user, models: [`mothership-model-${model.id}-r1`], duration: "2m" });
  expect(calls[0]).toMatchObject({ user, stream: false });
  expect(calls[0].messages).toHaveLength(33);
  expect((calls[0].messages as {content: string}[])[0].content).toBe("问".repeat(8193));
  expect(calls[0]).not.toHaveProperty("max_tokens");
  expect(deleted).toBe(1);
  expect((await ask()).status).toBe(503);
  expect((await get("mine")).report.totals.requests).toBe(0);
  const usage = await get("usage?extensionId=" + id);
  expect(usageUsers.at(-1)).toBe(user);
  expect(usage.extensions).toEqual([expect.objectContaining({ id, name: "chat-test", spend: 2, requests: 1 })]);
  expect(usage.accounts).toEqual([]);
  expect(usage.organizations).toEqual([]);
  expect(usage.models[0].id).toBe(model.id);
  expect((await request(app, `/api/model-gateway/usage?extensionId=${id}&organizationId=${scope.organizationId}`, { cookie })).status).toBe(422);
  expect((await request(app, `/api/model-gateway/mine?extensionId=${id}`, { cookie: member })).status).toBe(400);
  const reset = await resetBudget(quotaRevision);
  expect(reset.status).toBe(200);
  const resetData = (await reset.json()).data as ExtensionQuota;
  expect(resetData).toMatchObject({ remaining: 2, used: 0 });
  policyRevision = resetData.revision;
  await adjustOK(20);
  // 已发请求但尚无响应头：客户端取消须中止真实上游连接，并释放临时 Key。
  const started = Promise.withResolvers<void>(), cancelledFetch = Promise.withResolvers<void>(), removed = Promise.withResolvers<void>();
  beforeHeaders = { started: started.resolve, cancelled: cancelledFetch.resolve, released: removed.resolve };
  const waiting = (await live()).body!.getReader();
  expect((await waiting.read()).done).toBe(false);
  const pending = waiting.read();
  await started.promise;
  await waiting.cancel();
  expect((await pending).done).toBe(true);
  await Promise.all([cancelledFetch.promise, removed.promise]);
  beforeHeaders = undefined;
  // 响应头已到：不发送尾帧，直到消费端确实拿到进度和首段。取消及撤权都不能提前回收计费用的 Key。
  async function begin(modelId = model.id) {
    const response = await live("live/stream", headers, modelId);
    expect(response.headers.get("content-type")).toStartWith("text/event-stream");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('event: chunk\ndata: {"content":"开始"}\n\n');
    expect((await reader.read()).value).toBe('event: chunk\ndata: {"content":"你"}\n\n');
    return reader;
  }
  const complete = await begin();
  expect(calls[1]).toMatchObject({ user, stream: true, stream_options: { include_usage: true } });
  expect(calls[1]).not.toHaveProperty("max_tokens");
  settle(1);
  expect((await complete.read()).value).toContain("好".repeat(8192));
  expect((await complete.read()).value).toContain("event: done");
  await released[0].promise;
  const cancelled = await begin();
  await cancelled.cancel();
  expect(deleted).toBe(2);
  settle(2);
  await released[1].promise;
  expect((await cancelled.read()).done).toBe(true);
  expect(calls).toHaveLength(3);
  expect(deleted).toBe(3);
  expect((await get("extension-quotas"))[0]).toMatchObject({ used: 4, remaining: 16 });
  const revoked = await begin();
  expect((await grant(5, [])).status).toBe(200);
  expect((await states()).operations.map((op: { key: string }) => op.key)).toContain("ask");
  expect((await (await events("?action=revoke&entry=operations.ask")).json()).data.items[0].details.modelId).toBe(model.id);
  expect((await revoked.read()).value).toBe("event: error\ndata: {}\n\n");
  expect((await revoked.read()).done).toBe(true);
  expect(deleted).toBe(3);
  settle(3);
  await released[2].promise;
  expect((await get("extension-quotas"))[0].used).toBe(6);
  expect(await provider.tasks[0].admit!(crypto.randomUUID(), undefined, AbortSignal.timeout(2000))).toBe(true);
  // 两个管理员基于同一份预算修订交错保存：旧表单不能覆盖暂停状态，也不能恢复模型调用。
  const concurrent = (await get("extension-quotas"))[0] as ExtensionQuota;
  expect(concurrent.revision).toBe(policyRevision);
  const paused = await adjustOK(20, true, cookie, quotaRevision, concurrent.revision);
  expect(paused).toMatchObject({ paused: true, budget: 20, revision: concurrent.revision + 1 });
  expect((await adjust(30, false, cookie, quotaRevision, concurrent.revision)).status).toBe(409);
  expect((await get("extension-quotas"))[0]).toMatchObject({ paused: true, budget: 20, revision: paused.revision });
  expect((await ask()).status).toBe(503);
  expect(calls).toHaveLength(4);
  const resumed = await adjustOK(20, false, cookie, quotaRevision, paused.revision);
  expect(resumed.paused).toBe(false);
  expect((await resetBudget(quotaRevision, paused.revision)).status).toBe(409);
  const resetAfterPause = await resetBudget(quotaRevision, resumed.revision);
  expect(resetAfterPause.status).toBe(200);
  policyRevision = ((await resetAfterPause.json()).data as ExtensionQuota).revision;
  expect((await grant(6, [id])).status).toBe(200);
  // 未授权模型的 grantRevision 不会随卸载递增，不能只靠模型修订拒绝旧确认。
  const [other] = await db.insert(gatewayModel).values({ id: streamModelId, name: "另一模型", alias: "other", apiKey: "sealed",
    enabled: true, config, activeConfig: config, activeRevision: 1 }).returning();
  const staleGrant = () => grant(other.grantRevision, [id], [], cookie, opened, other.id);
  // 任务已受理，之后暂停自动调度不打断本轮执行。
  expect(await provider.tasks[0].admit!(crypto.randomUUID(), undefined, AbortSignal.timeout(2000))).toBe(true);
  dailyPaused = true;
  expect((await (await request(app, base, { cookie })).json()).data.items[0].schedules.daily).toBe(false);
  await daily();
  dailyPaused = false;
  expect(calls[4]).toMatchObject({ user, messages: [{ role: "user", content: "每日摘要" }] });
  const [file] = await db.select().from(extensionFile).where(sql`${extensionFile.installationId} = ${id}`);
  expect(file.path).toBe(`console-extension-data/${id}/summary`);
  const summary = await deps.objectStore.read(`console-extension-blobs/${id}/${file.objectId}`);
  expect(await new Response(summary.body).text()).toBe("已回答");
  const disabled = await request(app, base + "/chat-test/selection", { cookie, method: "PUT", body: { digest: null, revision: 1 } });
  expect(disabled.status).toBe(200);
  expect((await disabled.json()).data.revision).toBe(2);
  expect((await ask()).status).toBe(403);
  expect((await live()).status).toBe(403);
  expect((await request(app, operations + "info", { method: "GET", cookie: member, headers })).status).toBe(403);
  await expect(daily()).rejects.toThrow("扩展已停用");
  expect(calls).toHaveLength(5);
  await restart();
  expect((await ask()).status).toBe(404);
  expect((await get("extension-quotas"))[0]).toMatchObject({ active: false, budget: 20 });
  expect((await request(app, `${base}/${id}/uninstall`, { cookie, body: { revision: 2 } })).status).toBe(200);
  expect((await get("usage?extensionId=" + id)).totals.spend).toBe(10);
  expect(await install(3)).toBe(id);
  const reinstalled = await get("models");
  expect(reinstalled.models).toContainEqual(expect.objectContaining({ id: model.id, extensionIds: [], grantRevision: 8 }));
  expect((await grant(7, [id])).status).toBe(409);
  expect((await staleGrant()).status).toBe(409);
  expect((await adjust(20)).status).toBe(409);
  expect((await resetBudget(quotaRevision)).status).toBe(409);
  const fresh = (await get("extension-quotas"))[0];
  expect(fresh.budget).toBe(0);
  expect(fresh.installationRevision).not.toBe(opened);
  expect((await grant(other.grantRevision, [id], [], cookie, reinstalled.extensions[0].installationRevision, other.id)).status).toBe(200);
  const freshAdjusted = await adjustOK(20, false, cookie, fresh.installationRevision, fresh.revision);
  expect(freshAdjusted).toMatchObject({ budget: 20, paused: false });
  const freshReset = await resetBudget(fresh.installationRevision, freshAdjusted.revision);
  expect(freshReset.status).toBe(200);
  policyRevision = ((await freshReset.json()).data as ExtensionQuota).revision;
  await restart();
  const current = (await (await request(app, base + "/catalog", { cookie: member })).json()).data[0];
  headers["X-Mothership-Generation"] = current.generation;
  const askAgain = (id: string) => request(app, operations + "ask", { cookie: member,
    headers: { "X-Mothership-Generation": current.generation }, body: { id, extra: false } });
  expect((await askAgain(model.id)).status).toBe(503);
  expect((await askAgain(other.id)).status).toBe(200);
  expect(calls).toHaveLength(6);
  expect(deleted).toBe(6);
  // 客户端取消与定时任务提前结束都只停止交付。分别在尾帧和临时 Key 删除处阻塞。
  for (const source of ["http", "scheduled"]) {
    if (source === "scheduled") {
      restarted = Promise.withResolvers<void>();
      await restart();
    }
    const index = calls.length;
    const [currentProvider] = await host.schedules();
    const first = () => currentProvider.tasks[1].execute({ trigger: "scheduled", runId: crypto.randomUUID(),
      scheduledAt: new Date().toISOString(), signal: new AbortController().signal });
    blockedDelete = { arrived: Promise.withResolvers<void>(), gate: Promise.withResolvers<void>(), done: Promise.withResolvers<void>() };
    try {
      if (source === "http") {
        const pendingStream = await begin(other.id);
        await pendingStream.cancel();
        expect((await pendingStream.read()).done).toBe(true);
      } else {
        await first();
      }
      expect(calls).toHaveLength(index + 1);
      const { bootId, snapshot } = (await (await request(app, base, { cookie })).json()).data.restart;
      const attempt = () => request(app, base + "/restart", { cookie, method: "POST",
        body: { bootId, snapshot, requestId: crypto.randomUUID() } });
      expect((await attempt()).status).toBe(409);
      settle(index);
      await blockedDelete.arrived.promise;
      expect(deleted).toBe(index);
      expect((await attempt()).status).toBe(409);
      blockedDelete.gate.resolve();
      await blockedDelete.done.promise;
      let accepted: Response | undefined;
      for (let i = 0; i < 20; i++) {
        accepted = await attempt();
        if (accepted.status === 200) break;
        await Bun.sleep(10);
      }
      expect(accepted?.status).toBe(200);
      // 一旦接受重启，不能在退出前抢跑另一次模型请求。
      await expect(first()).rejects.toThrow("模型调用失败");
      expect(calls).toHaveLength(index + 1);
      await restarted.promise;
      expect(deleted).toBe(index + 1);
    } finally {
      blockedDelete.gate.resolve();
    }
  }
  expect(restarts).toBe(2);
}, 25000);

test.skipIf(!url)("空模型声明不被视为模型扩展，不能使用或新增模型授权", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const { db } = isolated;
  const key = "old-empty-models", digest = "b".repeat(64);
  const [row] = await db.insert(installation).values({ key, desired: digest, running: digest, generation: crypto.randomUUID() }).returning();
  const manifest = unpack(await example("langfuse")).manifest;
  const historical = { ...manifest, key, capabilities: { storage: {}, models: {} } };
  await db.insert(artifact).values({ key, version: manifest.version, digest, manifest: historical });
  expect(await modelInstallations(db)).toMatchObject([{ id: row.id, installed: false, active: false }]);
  await db.update(installation).set({ desired: null, running: null, generation: null });
  expect(await modelInstallations(db, [row.id])).toMatchObject([{ id: row.id, installed: false, active: false }]);
});

test.skipIf(!url)("卸载持有安装锁时并发删除模型，双方提交且每个安装只撤权一次", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const { db } = isolated;
  const { identity, cookie, request } = await enterpriseFixture(db);
  const secret = crypto.randomUUID();
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    return new URL(req.url).pathname === "/model/delete" ? Response.json({}) : new Response(null, { status: 404 });
  } });
  await using stop = { [Symbol.asyncDispose]: async () => { proxy.stop(true); } };
  const models = createModelsModule({ db, identity, access: async () => null,
    gateway: { baseURL: new URL("/v1/", proxy.url), key: "fixture-master" },
    management: { secret, directory: identity.directory, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      extensionAudit: recordModelChange, runtimeReference: () => null, runtimeScope: async () => null } });
  const [first, second] = await db.insert(installation).values([{ key: "alpha" }, { key: "beta" }]).returning();
  const [model] = await db.insert(gatewayModel).values({ name: "测试", alias: "delete-model", apiKey: "sealed",
    config: { protocol: "openai", baseURL: "https://fixture.invalid", model: "chat", contextWindow: 4096,
      inputCostPerMillion: 1, outputCostPerMillion: 2, supportsTools: false, supportsImages: false } }).returning();
  await replaceGrants(db, "model", model.id, { organizationIds: [], userIds: [], extensionIds: [first.id, second.id] });
  const gateway = createApp(models.plugin);
  let deletion!: Promise<Response>;
  const host = createConsoleExtensions({ db, identity, secret, origin, objectStore: null, models: { ...models.extensions,
    async uninstall(tx, id, actorId) {
      // 卸载已取得安装行锁。等删除事务确实被它阻塞后，再放行卸载的授权清理，避免依赖计时猜测。
      deletion = request(gateway, `/api/model-gateway/models/${model.id}`, { cookie, method: "DELETE" });
      const deadline = AbortSignal.timeout(3000);
      while (true) {
        deadline.throwIfAborted();
        const [waiting] = await tx.execute(sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
        if (waiting) break;
      }
      await models.extensions.uninstall(tx, id, actorId);
    },
  } });
  await using finish = { [Symbol.asyncDispose]: () => host.close() };
  await host.start();
  const uninstall = await request(createApp(host.plugin), `${base}/${first.id}/uninstall`, { cookie, body: { revision: first.revision } });
  const removed = await deletion;
  expect([uninstall.status, removed.status]).toEqual([200, 200]);
  expect((await readGrants(db, "model", [model.id])).has(model.id)).toBe(false);
  const events = await db.select().from(extensionEvent).where(sql`${extensionEvent.action} = 'revoke'`);
  expect(events.map(e => e.installationId).sort()).toEqual([first.id, second.id].sort());
  expect(events.every(e => e.details?.modelId === model.id)).toBe(true);
}, 10000);

test.skipIf(!url)("清单不兼容的模型扩展在加载失败及停用后均不能新增授权，历史授权可撤销", async () => {
  await using f = await packageHost();
  const { db } = f;
  const { identity, cookie, request } = await enterpriseFixture(db);
  const models = createModelsModule({ db, identity, access: async () => null, gateway: null,
    management: { secret: crypto.randomUUID(), directory: identity.directory, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      runtimeReference: () => null, runtimeScope: async () => null } });
  const app = createApp(models.plugin);
  const key = "incompatible-models", digest = "c".repeat(64);
  const { manifest } = unpack(pack({ key, version: "1.0.0", name: "历史",
    contributes: { operations: [{ key: "ask", models: true as const, method: "POST", output: z.strictObject({}) }] },
  }, "export function activate(){return {handlers:{ask(){return {}}}}}"));
  const historical = { ...manifest, host: "^2" };
  const [{ id }] = await db.insert(installation).values({ key, desired: digest, revision: 1,
    failure: { code: "EXTENSION_CONTRACT_INVALID" } }).returning();
  await db.insert(artifact).values({ key, digest, version: manifest.version, manifest: historical });
  await db.insert(extensionEvent).values({ installationId: id, action: "select", digest });
  const [model] = await db.insert(gatewayModel).values({ name: "测试", alias: "test-grants", apiKey: "sealed",
    config: { protocol: "openai", baseURL: "https://fixture.invalid", model: "chat", contextWindow: 4096,
      inputCostPerMillion: 1, outputCostPerMillion: 2, supportsTools: false, supportsImages: false } }).returning();
  await replaceGrants(db, "model", model.id, { organizationIds: [], userIds: [], extensionIds: [id] });
  const path = "/api/model-gateway/models";
  const change = (grantRevision: number, revision: number, grant: boolean) =>
    request(app, `${path}/${model.id}/organizations`, { cookie, method: "PATCH", body: { organizationIds: [], grantRevision,
      extensionIds: grant ? [id] : [], extensionRevisions: grant ? { [id]: revision } : {} } });
  const listing = async () => (await (await request(app, path, { cookie })).json()).data;
  expect((await listing()).extensions).toEqual([{ id, key, installed: false, active: false, installationRevision: 1 }]);
  const revoked = await change(model.grantRevision, 1, false);
  expect(revoked.status).toBe(200);
  const { grantRevision } = (await revoked.json()).data;
  async function expectDenied(revision: number) {
    const denied = await change(grantRevision, revision, true);
    expect(denied.status).toBe(422);
    expect((await denied.json()).error.code).toBe("MODEL_EXTENSION_REQUIRED");
    expect(await listing()).toMatchObject({ extensions: [], models: [{ grantRevision, extensionIds: [] }] });
  }
  await expectDenied(1);
  expect((await f.host.call(`${base}/${key}/selection`, "PUT", { revision: 1, digest: null })).status).toBe(200);
  await expectDenied(2);
});

test.skipIf(!url)("扩展不再声明 models 后历史授权可保留或撤销，但不能新增且回退后恢复可用", async () => {
  const { client } = openDatabase(url!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(url!, client);
  const { db } = isolated;
  const fixture = await enterpriseFixture(db);
  const secret = crypto.randomUUID();
  const models = createModelsModule({ db, identity: fixture.identity, access: async () => null, gateway: null,
    management: { secret, directory: fixture.identity.directory, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      runtimeReference: () => null, runtimeScope: async () => null } });
  const deps = { db, identity: fixture.identity, secret, origin, models: models.extensions, objectStore: archiveStore(new Map()) };
  let host = createConsoleExtensions(deps);
  await using finish = { [Symbol.asyncDispose]: () => host.close() };
  await host.start();
  let app = createApp(host.plugin, models.plugin);
  async function restartHost() {
    await host.close();
    host = createConsoleExtensions(deps);
    await host.start();
    app = createApp(host.plugin, models.plugin);
  }
  const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const v1 = pack({ name: "历史", key: "history-test", version: "1.0.0", contributes: {
    pages: [{ key: "home", title: "测试", area: "work", access: "authenticated" }],
    operations: [{ key: "ask", models: true as const, method: "POST", access: "authenticated", input: z.strictObject({ id: z.string() }), output: z.strictObject({ content: z.string() }) }] } },
    "export function activate(){return {handlers:{ask:()=>({content:'ok'})}}}",
    "export function register(){return {pages:{home:()=>null}}}");
  const v2 = pack({ name: "历史", key: "history-test", version: "2.0.0", contributes: {
    pages: [{ key: "home", title: "测试", area: "work", access: "authenticated" }],
    operations: [{ key: "ask", method: "POST", access: "authenticated", input: z.strictObject({ id: z.string() }), output: z.strictObject({ content: z.string() }) }] } },
    "export function activate(){return {handlers:{ask:()=>({content:'plain'})}}}",
    "export function register(){return {pages:{home:()=>null}}}");
  async function upload(bytes: Uint8Array, revision: number) {
    const previewForm = new FormData();
    previewForm.set("file", new File([Buffer.from(bytes)], "extension.zip"));
    const preview = await app.handle(new Request(origin + base + "/packages", { method: "POST",
      headers: { origin, cookie: fixture.cookie }, body: previewForm }));
    expect(preview.status).toBe(200);
    const { digest: fileDigest } = (await preview.json()).data as { digest: string };
    const form = new FormData();
    form.set("file", new File([Buffer.from(bytes)], "extension.zip"));
    form.set("digest", fileDigest);
    form.set("revision", String(revision));
    const response = await app.handle(new Request(origin + base + "/packages", { method: "POST",
      headers: { origin, cookie: fixture.cookie }, body: form }));
    expect(response.status).toBe(200);
    return (await response.json()).data as { id: string; revision: number };
  }
  const installed = await upload(v1, 0);
  const id = installed.id;
  await restartHost();
  const config = { protocol: "openai" as const, baseURL: "https://fixture.invalid", model: "chat", contextWindow: 4096,
    inputCostPerMillion: 1, outputCostPerMillion: 2, supportsTools: false, supportsImages: false };
  const seedModel = async (alias: string) => (await db.insert(gatewayModel).values({ id: crypto.randomUUID(), name: "模型",
    alias, apiKey: "sealed", enabled: true, config, activeConfig: config, activeRevision: 1 }).returning())[0]!;
  const model = await seedModel("history-model");
  const grantPath = (modelId: string) => `/api/model-gateway/models/${modelId}/organizations`;
  const patchGrant = (modelId: string, body: unknown) =>
    fixture.request(app, grantPath(modelId), { cookie: fixture.cookie, method: "PATCH", body });
  type Listing = { models: GatewayModel[]; extensions: ExtensionOption[] };
  const listing = async () =>
    (await (await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie })).json()).data as Listing;
  expect((await patchGrant(model.id, { organizationIds: [fixture.scope.organizationId], extensionIds: [id],
    extensionRevisions: { [id]: 1 }, grantRevision: model.grantRevision })).status).toBe(200);
  await upload(v2, 1);
  await restartHost();
  let state = await listing();
  expect(state.extensions).toContainEqual({ id, key: "history-test", installed: false, active: false, installationRevision: 2 });
  let current = state.models.find(item => item.id === model.id)!;
  expect(current.extensionIds).toEqual([id]);
  // 仅调整组织或个人授权时不提交扩展字段，历史授权保持不变。
  const orgOnly = await patchGrant(model.id, { organizationIds: [], userIds: [], grantRevision: current.grantRevision });
  expect(orgOnly.status).toBe(200);
  current = (await orgOnly.json()).data as GatewayModel;
  expect(current.extensionIds).toEqual([id]);
  const userOnly = await patchGrant(model.id, { organizationIds: [], userIds: [fixture.actor.userId], grantRevision: current.grantRevision });
  expect(userOnly.status).toBe(200);
  current = (await userOnly.json()).data as GatewayModel;
  expect(current.extensionIds).toEqual([id]);
  expect(current.userIds).toEqual([fixture.actor.userId]);
  // 历史授权不能新增到未授权的模型，也不能用升级前的安装修订保留或撤销。
  const other = await seedModel("history-other");
  expect((await patchGrant(other.id, { organizationIds: [fixture.scope.organizationId], extensionIds: [id],
    extensionRevisions: { [id]: 2 }, grantRevision: other.grantRevision })).status).toBe(422);
  expect((await patchGrant(model.id, { organizationIds: [], userIds: [fixture.actor.userId], extensionIds: [id],
    extensionRevisions: { [id]: 1 }, grantRevision: current.grantRevision })).status).toBe(409);
  // 升级后的版本停用并重启，仍按最近确认版本识别为历史授权。
  const disabled = await fixture.request(app, `${base}/history-test/selection`, { cookie: fixture.cookie, method: "PUT",
    body: { digest: null, revision: 2 } });
  expect(disabled.status).toBe(200);
  expect((await disabled.json()).data.revision).toBe(3);
  await restartHost();
  state = await listing();
  expect(state.extensions).toContainEqual({ id, key: "history-test", installed: false, active: false, installationRevision: 3 });
  const revoked = await patchGrant(model.id, { organizationIds: [], userIds: [fixture.actor.userId], extensionIds: [],
    extensionRevisions: {}, grantRevision: current.grantRevision });
  expect(revoked.status).toBe(200);
  current = (await revoked.json()).data as GatewayModel;
  expect(current.extensionIds).toEqual([]);
  state = await listing();
  expect(state.extensions.find(item => item.id === id)).toBeUndefined();
  // 回退到声明 models 的版本后，模型能力与新增授权资格恢复；之前撤销的授权不会被恢复。
  const selected = await fixture.request(app, `${base}/history-test/selection`, { cookie: fixture.cookie, method: "PUT",
    body: { digest: digest(v1), revision: 3 } });
  expect(selected.status).toBe(200);
  expect((await selected.json()).data.revision).toBe(4);
  await restartHost();
  state = await listing();
  expect(state.extensions).toContainEqual({ id, key: "history-test", installed: true, active: true, installationRevision: 4 });
  expect((await patchGrant(model.id, { organizationIds: [], userIds: [fixture.actor.userId], extensionIds: [id],
    extensionRevisions: { [id]: 4 }, grantRevision: current.grantRevision })).status).toBe(200);
}, 20000);
