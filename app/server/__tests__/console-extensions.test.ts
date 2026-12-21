import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { createConsoleExtensions, exposeServices, modelInstallations, type BuiltinServices } from "@mothership/console-extensions";
import { businessHost } from "../business-host";
import { createModelsModule } from "@mothership/models";
import { gatewayModel } from "../../../packages/models/db/schema";
import { artifact, extensionEvent, extensionFile, installation, servicePolicy } from "../../../packages/console-extensions/db/schema";
import { pack, unpack, z, defineExtension } from "@mothership/console-sdk";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import type { Permissions } from "@mothership/authorization";
import { replaceGrants } from "@mothership/authorization/acl";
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
      session.loggedIn ? { userId: session.account, name: "Admin", email: "user@example.test", platformAdmin: false, permissions } : null,
    membership: async (organizationId: string) => organizationId === team && session.account === "owner" ? {
      organizationId, id: "member", generation: "one", permissions: session.teamAdmin ? { "organizationExtension.manage": "organization" as const } : {} as Permissions,
    } : null,
  };
  const deps = { db: isolated.db, secret: crypto.randomUUID(), identity, origin, objectStore };
  async function boot(safe = false) {
    const ext = createConsoleExtensions({ ...deps, services, safe });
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
      return { text, status: response.status, data: json.data, error: json.error };
    };
    return { ...ext, call, handle: app.handle };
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

test.skipIf(!url)("同一消费方跨进程切换服务，重启前不改变目标，升级失败保留已运行实现", async () => {
  const contract = { contract: "sample.format", version: "1.0.0", methods: { format: {
    input: z.strictObject({ text: z.string() }), output: z.strictObject({ result: z.string() }),
  } } };
  const user = { contract: "mothership.sample.user", version: "1.0.0", methods: { current: { output: z.strictObject({ id: z.string() }) } } };
  const identity = exposeServices("identity", { provides: { session: { ...user, access: "authenticated" } } }, {
    session: { current: ({ actor }) => ({ id: actor.kind === "user" ? actor.userId : "wrong" }) },
  }, actor => !!actor);
  const caller = exposeServices("report", { consumes: { formatter: { ...contract, optional: true } } }, {}, () => false);
  const host = businessHost();
  await host.install("identity", [], () => identity, (value, life) => life.expose(value));
  await host.install("report", ["identity"], () => caller, (value, life) => life.expose(value));
  await using fixture = await packageHost(host.services());
  const provider = (key: string, version = "1.0.0", broken = false, serviceVersion = "1.0.0") => pack({
    key, version, name: key, host: "^2", contributes: {}, services: { consumes: { user },
      provides: { formatter: { ...contract, version: serviceVersion, access: "authenticated", implements: true } } },
  }, `export function activate(){return {services:{formatter:{async ${broken ? "wrong" : "format"}({input,services,signal}){
    if(input.text === 'invalid') return {result:42,secret:'sensitive'};
    if(input.text === 'wait') await new Promise(resolve=>signal.addEventListener('abort',resolve));
    return {result:'${key}:'+(await services.user.current({})).id+':'+input.text};
  }}}}}`);
  const client = pack({ key: "editor", name: "编辑器", version: "1.0.0", host: "^2",
    services: { consumes: { formatter: { ...contract, version: "^1" } } },
    contributes: { operations: [{ key: "render", method: "POST", access: "authenticated", ...contract.methods.format }] },
  }, `export function activate(){return {handlers:{render({input,services}){
    return services.formatter.format(input.text==='forge'?{text:1}:input,input.text==='wait'?{timeoutMs:100}:undefined);
  }}}}`);
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const bindings = base + "/service-bindings";
  const info = async () => (await fixture.host.call(bindings)).data;
  const status = async (key: string) => (await fixture.host.call(base)).data.items.find((item: { key: string }) => item.key === key);
  const render = async (text: string) => {
    const current = await status("editor");
    return fixture.host.call(`/api/v1/extensions/${current.id}/operations/render`, "POST", { text }, { "X-Mothership-Generation": current.generation });
  };
  try {
    expect((await fixture.upload(client)).status).toBe(200);
    await restart();
    expect((await status("editor")).failure).toMatchObject({ code: "EXTENSION_SERVICE_REQUIRED",
      params: { reason: "MISSING", contract: "sample.format", declared: "^1" } });
    const first = await fixture.upload(provider("first"));
    expect(first.status).toBe(200);
    const second = await fixture.upload(provider("second", "1.0.0", true));
    expect(second.status).toBe(200);
    // 暂时读不到一家归档时，不得把歧义绑定改成唯一实现并发送业务数据。
    const path = `console-extensions/${(await status("first")).desired}.zip`;
    const archive = fixture.objects.get(path)!;
    fixture.objects.delete(path);
    await restart();
    expect((await status("editor")).failure.code).toBe("EXTENSION_SERVICE_REQUIRED");
    fixture.objects.set(path, archive);
    const { revision, links } = await info();
    const link = links.find((l: { key: string }) => l.key === "editor");
    expect(link.issue).toBe("ambiguous");
    const cause = { reason: "AMBIGUOUS", contract: "sample.format", declared: "^1", services: "first, second" };
    expect(link.diagnostic.params).toEqual(cause);
    expect((await status("editor")).failure.params).toEqual(cause);
    const change = { id: link.id, revision, kind: "default", provider: first.data.id };
    delete fixture.permissions["extension.manage"];
    expect((await fixture.host.call(bindings, "PUT", change)).status).toBe(403);
    fixture.permissions["extension.manage"] = "all";
    expect((await fixture.host.call(bindings, "PUT", change)).status).toBe(200);
    expect((await fixture.host.call(bindings, "PUT", change)).status).toBe(409);
    expect((await status("editor")).pendingProvider).toBe("first");
    expect((await info()).links.find((l: { id: string }) => l.id === link.id)).toMatchObject({
      previousFailure: { params: cause }, status: "pending", provider: first.data.id,
    });
    await restart();
    expect((await render("ok")).data).toEqual({ result: "first:owner:ok" });
    expect((await render("forge")).status).toBe(422);
    const bad = await render("invalid");
    expect(bad.status).toBe(502);
    expect(bad.text).not.toContain("sensitive");
    expect((await render("wait")).error.code).toBe("EXTENSION_CALL_CANCELLED");
    expect((await fixture.upload(provider("first", "2.0.0", false, "2.0.0"), 1)).status).toBe(409);
    expect((await fixture.host.call(bindings, "PUT", { ...change, revision: (await info()).revision, kind: "override", provider: second.data.id })).status).toBe(200);
    expect((await render("x")).data.result).toBe("first:owner:x");
    const editorLink = async () => (await info()).links.find((l: { id: string }) => l.id === link.id);
    expect(await editorLink()).toMatchObject({ status: "pending", provider: second.data.id, active: { id: first.data.id } });
    const confirmed = (await fixture.host.call(base)).data;
    expect(confirmed.serviceChanges).toBe(true);
    const secondPath = `console-extensions/${(await status("second")).desired}.zip`;
    const saved = fixture.objects.get(secondPath)!;
    fixture.objects.delete(secondPath);
    // 连续重启不能把已失败的新目标误记为成功快照。
    for (let attempt = 0; attempt < 2; attempt++) {
      await restart();
      expect((await render("x")).data.result).toBe("first:owner:x");
      expect(await editorLink()).toMatchObject({ status: "failed", provider: second.data.id, active: { id: first.data.id } });
      expect((await fixture.host.call(base)).data.serviceFailures).toContain("editor/formatter");
      expect((await editorLink()).diagnostic.code).toBe("EXTENSION_ARCHIVE_MISSING");
      expect((await fixture.host.call(base + "/first/selection", "PUT", { digest: null, revision: 1 })).error.code).toBe("EXTENSION_SERVICE_REQUIRED");
    }
    fixture.objects.set(secondPath, saved);
    await restart();
    expect((await status("second")).failure.code).toBe("EXTENSION_ACTIVATION_FAILED");
    expect((await render("x")).data.result).toBe("first:owner:x");
    expect((await fixture.host.call(base)).data.serviceRevision).toBe(confirmed.serviceRevision);
    expect((await fixture.upload(provider("second", "1.0.1"), 1)).status).toBe(200);
    const repaired = await info();
    await restart();
    expect((await fixture.host.call(base)).data).toMatchObject({ serviceChanges: false, serviceRevision: repaired.revision, serviceFailures: [] });
    expect((await render("x")).data.result).toBe("second:owner:x");
    const api = await fixture.host.clients(caller, new Request(origin));
    expect(await api.formatter!.format({ text: "hello" })).toEqual({ result: "first:owner:hello" });
    expect((await fixture.upload(provider("second", "1.1.0", true, "1.1.0"), 2)).status).toBe(200);
    await restart();
    const active = await status("second");
    expect(active.running).not.toBe(active.desired);
    expect(active.failure.code).toBe("EXTENSION_ACTIVATION_FAILED");
    expect(await editorLink()).toMatchObject({ status: "failed", active: { id: second.data.id, version: "1.0.0" } });
    const events = await fixture.db.select({ action: extensionEvent.action, digest: extensionEvent.digest }).from(extensionEvent)
      .where(sql`${extensionEvent.installationId} = ${second.data.id}`);
    expect(events).toContainEqual({ action: "failed", digest: active.desired });
    expect(events).toContainEqual({ action: "rollback", digest: active.running });
    expect(events).not.toContainEqual({ action: "activate", digest: active.desired });
    expect((await render("x")).data.result).toBe("second:owner:x");
    const original = (await status("first")).running;
    expect((await fixture.host.call(base + "/first/selection", "PUT", { digest: null, revision: 1 })).status).toBe(200);
    expect((await fixture.host.clients(caller, new Request(origin))).formatter).toBeUndefined();
    await restart();
    expect((await fixture.host.clients(caller, new Request(origin))).formatter).toBeUndefined();
    expect((await fixture.host.call(base + "/first/selection", "PUT", { digest: original, revision: 2 })).status).toBe(200);
    await restart();
    expect(await (await fixture.host.clients(caller, new Request(origin))).formatter!.format({ text: "back" })).toEqual({ result: "first:owner:back" });
  } finally { await fixture.host.close(); await host.close(); }
}, 20000);

test.skipIf(!url)("可选服务只限制关联功能，后台任务必须获得明确的方法授权", async () => {
  await using fixture = await packageHost();
  const message = { output: z.strictObject({ caller: z.string() }) };
  const contract = { contract: "notice.send", version: "1.0.0", methods: { send: message, remove: message } };
  const provider = pack({ key: "notice", version: "1.0.0", host: "^2", name: "提醒", contributes: {},
    services: { provides: { notice: { ...contract, background: ["send", "remove"] } } },
  }, `export function activate(){return {services:{notice:{remove(){return {caller:'removed'}},send({actor}){return {caller:actor.kind==='service'?actor.installationId:'user'}}}}}}`);
  const consumer = pack({ key: "jobs", version: "1.0.0", host: "^2", name: "任务",
    features: { reminder: { name: "提醒", requires: ["services.notice"] } },
    services: { consumes: { notice: { ...contract, optional: true } } },
    capabilities: { scheduler: { purpose: "每日报告" } },
    contributes: { schedules: [{ key: "daily", title: "每日提醒", cron: "0 8 * * *" }],
      operations: [{ key: "status", method: "GET", output: contract.methods.send.output },
        { key: "remind", method: "POST", feature: "reminder", output: contract.methods.send.output }] },
  }, `export function activate(){let caller='';return {handlers:{status:()=>({caller}),remind:({services})=>services.notice.send({})},
    schedules:{async daily({services}){caller=services.notice?.remove?'overgranted':services.notice?.send?(await services.notice.send({})).caller:'none'}}}}`);
  const { id } = (await fixture.upload(consumer)).data;
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const run = async () => (await fixture.host.schedules())[0].tasks[0].execute({ trigger: "scheduled", runId: crypto.randomUUID(),
    scheduledAt: new Date().toISOString(), signal: AbortSignal.timeout(2000) });
  const call = async (op = "status") => {
    const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => id === item.id);
    return fixture.host.call(`/api/v1/extensions/${id}/operations/${op}`, op === "status" ? "GET" : "POST", op === "status" ? undefined : {},
      { "X-Mothership-Generation": generation });
  };
  await restart();
  const inactive = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
  const headers = { "X-Mothership-Generation": inactive.generation };
  const path = `/api/v1/extensions/${id}/operations/remind`;
  expect(await fixture.host.call(path, "GET", undefined, headers)).toMatchObject({ status: 404, error: { code: "EXTENSION_OPERATION_NOT_FOUND" } });
  expect(await fixture.host.call(path + "/stream", "POST", {}, headers)).toMatchObject({ status: 404, error: { code: "EXTENSION_OPERATION_NOT_FOUND" } });
  delete fixture.permissions["extension.read"];
  expect(await call("remind")).toMatchObject({ status: 403, error: { code: "PERMISSION_DENIED" } });
  fixture.permissions["extension.read"] = "all";
  expect(await call("remind")).toMatchObject({ status: 503, error: { code: "EXTENSION_SERVICE_UNAVAILABLE" } });
  expect((await call()).status).toBe(200);
  expect((await fixture.upload(provider)).status).toBe(200);
  await restart();
  expect((await call("remind")).data.caller).toBe("user");
  await run();
  expect((await call()).data.caller).toBe("none");
  const endpoint = base + "/service-bindings";
  const { revision, links: [link] } = (await fixture.host.call(endpoint)).data;
  const body = { kind: "background", revision, id: link.id, provider: link.provider };
  expect((await fixture.host.call(endpoint, "PUT", { ...body, methods: ["other"] })).status).toBe(409);
  expect((await fixture.host.call(endpoint, "PUT", { ...body, methods: ["send"] })).status).toBe(200);
  // 自动选择、全局默认和单独覆盖都指向同一实现，不应取消已经授予的 send。
  for (const kind of ["default", "override"]) {
    const revision = (await fixture.host.call(endpoint)).data.revision;
    expect((await fixture.host.call(endpoint, "PUT", { ...body, revision, kind })).status).toBe(200);
    expect((await fixture.host.call(endpoint)).data.links[0].background).toEqual(["send"]);
  }
  await restart();
  await run();
  expect((await call()).data.caller).toBe(id);
  // 同一个安装先升级到不再消费服务的版本，停用、卸载再重装原包，旧任务不能取回授权。
  fixture.permissions["extension.uninstall"] = "all";
  const plain = pack({ key: "jobs", version: "2.0.0", host: "^2", name: "任务", contributes: { directory: true } });
  expect((await fixture.upload(plain, 1)).status).toBe(200);
  await restart();
  expect((await fixture.host.call(base + "/jobs/selection", "PUT", { digest: null, revision: 2 })).status).toBe(200);
  await restart();
  expect((await fixture.host.call(`${base}/${id}/uninstall`, "POST", { revision: 3 })).status).toBe(200);
  expect(await fixture.upload(consumer, 4)).toMatchObject({ status: 200, data: { id } });
  await restart();
  await run();
  expect((await call()).data.caller).toBe("none");
  expect((await call("remind")).data.caller).toBe("user");
  expect((await fixture.host.call(base + "/notice/selection", "PUT", { digest: null, revision: 1 })).status).toBe(200);
  expect((await call("remind")).error.code).toBe("EXTENSION_SERVICE_UNAVAILABLE");
  expect((await call()).data.caller).toBe("none");
  await restart();
  expect((await fixture.host.call(endpoint)).data.links[0]).toMatchObject({ status: "degraded", provider: link.provider });
  expect((await fixture.host.call(base)).data.serviceFailures).toEqual([]);
  expect((await call("remind")).error.code).toBe("EXTENSION_SERVICE_UNAVAILABLE");
  expect((await call()).status).toBe(200);
  // 明确选择了一个无法启动的实现，不能当作主动停用。
  const bad = await fixture.upload(pack({ key: "broken", version: "1.0.0", host: "^2", name: "失败", contributes: {},
    services: { provides: { notice: { ...contract, implements: true } } },
  }, `export function activate(){throw Error("broken")}`));
  expect(bad.status).toBe(200);
  const current = (await fixture.host.call(endpoint)).data;
  expect((await fixture.host.call(endpoint, "PUT", { kind: "override", revision: current.revision, id: link.id, provider: bad.data.id })).status).toBe(200);
  await restart();
  expect((await fixture.host.call(endpoint)).data.links[0].status).toBe("failed");
  expect((await fixture.host.call(base)).data.serviceFailures).toEqual(["jobs/notice"]);
}, 15000);

test.skipIf(!url)("可选服务缺失时资源和关联页面一起隐藏，不影响普通页面", async () => {
  await using fixture = await packageHost();
  fixture.permissions["extensionResource.read"] = "all";
  const manifest = (await import("../../../examples/console-extensions/enterprise/extension")).default;
  const bytes = pack({ ...manifest,
    services: { consumes: { search: { contract: "docs.read", optional: true, version: "^1", methods: { read: { output: z.strictObject({}) } } } } },
    features: { reports: { name: "报表", requires: ["services.search"] } },
    contributes: { pages: [{ key: "templates", title: "模板" }, { key: "home", title: "首页" }],
      resources: [{ ...manifest.contributes.resources[0], pageKey: "templates", feature: "reports" }] },
  }, await Bun.file(new URL("enterprise/server.mjs", examples)).text(), "export function register(){}");
  expect((await fixture.upload(bytes)).status).toBe(200);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  expect(await fixture.host.registry(undefined, (await fixture.identity.actor())!)).toEqual([]);
  const [item] = (await fixture.catalog()).data as CatalogItem[];
  expect(item.pages.map(page => page.key)).toEqual(["home"]);
});

test.skipIf(!url)("首次升级引入缺失依赖时保留旧版，失败候选不固定，明确选择后恢复目标", async () => {
  await using fixture = await packageHost();
  const read = { output: z.strictObject({ value: z.string() }) };
  const service = { contract: "docs.read", version: "1.0.0", methods: { read } };
  const reader = (upgrade: boolean) => pack({ key: "reader", name: "阅读", version: upgrade ? "2.0.0" : "1.0.0", host: "^2",
    contributes: { operations: [{ key: "read", method: "GET", ...read }] },
    services: upgrade ? { consumes: { docs: service } } : undefined,
  }, `export function activate(){return {handlers:{read:({services})=>${upgrade ? "services.docs.read({})" : "({value:'local'})"}}}}`);
  const provider = (key: string, broken: boolean) => pack({ key, name: key, version: "1.0.0", host: "^2", contributes: {},
    services: { provides: { docs: { ...service, implements: true } } },
  }, broken ? "export function activate(){throw Error()}" : `export function activate(){return {services:{docs:{read:()=>({value:'remote'})}}}}`);
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const state = async () => (await fixture.host.call(base)).data.items.find((item: { key: string }) => item.key === "reader");
  const value = async () => {
    const item = await state();
    const response = await fixture.host.call(`/api/v1/extensions/${item.id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": item.generation });
    return response.data.value;
  };
  expect((await fixture.upload(reader(false))).status).toBe(200);
  await restart();
  const original = (await state()).running;
  expect((await fixture.upload(reader(true), 1)).status).toBe(200);
  await restart();
  expect(await state()).toMatchObject({ running: original, failure: { code: "EXTENSION_SERVICE_REQUIRED", params: { reason: "MISSING" } } });
  expect(await value()).toBe("local");
  expect((await fixture.upload(provider("broken", true))).status).toBe(200);
  await restart();
  expect(await value()).toBe("local");
  const ready = await fixture.upload(provider("ready", false));
  expect(ready.status).toBe(200);
  const endpoint = base + "/service-bindings";
  const { revision, links: [link] } = (await fixture.host.call(endpoint)).data;
  expect(link.issue).toBe("ambiguous");
  expect((await fixture.host.call(endpoint, "PUT", { revision, kind: "override", id: link.id, provider: ready.data.id })).status).toBe(200);
  await restart();
  expect((await state()).failure).toBeNull();
  expect(await value()).toBe("remote");
}, 15000);

test.skipIf(!url)("临时回退不能固定旧服务：连续重启保持目标，修复后自动生效并固定真正成功的实现", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = (version: string) => ({ contract: "docs.read", version, methods: { read } });
  const client = (major: number) => pack({ key: "reader", name: "阅读", host: "^2", version: `${major}.0.0`,
    contributes: { operations: [{ key: "read", method: "GET", ...read }] },
    services: { consumes: { docs: { ...docs(`^${major}`), optional: major === 1 } } } },
    `export function activate(){return {handlers:{read:({services})=>services.docs?.read({})??{value:'local'}}}}`);
  const provider = (key: string, major: number, version: string, broken = false) => pack({ key, name: key, host: "^2", version,
    contributes: {}, services: { provides: { docs: { ...docs(`${major}.0.0`), implements: true } } } }, broken ?
    `export function activate(){throw Error('broken')}` : `export function activate(){return {services:{docs:{read:()=>({value:'${key}'})}}}}`);
  const { id } = (await fixture.upload(client(1))).data;
  const readValue = async () => {
    const item = (await fixture.host.call(base)).data.items.find((row: { id: string }) => row.id === id);
    return (await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": item.generation })).data.value;
  };
  const binding = async () => (await fixture.host.call(base + "/service-bindings")).data.links[0];
  await restart();
  expect(await readValue()).toBe("local");
  // 两个实现和目标版在同一批次加入。旧版之前没有成功绑定，不能让临时调用成为管理意图。
  expect((await fixture.upload(provider("legacy", 1, "1.0.0"))).status).toBe(200);
  const modern = await fixture.upload(provider("modern", 2, "1.0.0", true));
  expect(modern.status).toBe(200);
  expect((await fixture.upload(client(2), 1)).status).toBe(200);
  for (let attempt = 0; attempt < 2; attempt++) {
    await restart();
    expect(await readValue()).toBe("legacy");
    expect(await binding()).toMatchObject({ provider: modern.data.id, status: "failed", active: { key: "legacy" } });
  }
  expect((await fixture.upload(provider("modern", 2, "1.0.1"), 1)).status).toBe(200);
  await restart();
  expect(await readValue()).toBe("modern");
  expect((await binding()).status).toBeUndefined();
  expect((await fixture.upload(provider("another", 2, "1.0.0"))).status).toBe(200);
  await restart();
  expect(await readValue()).toBe("modern");
  expect(await binding()).toMatchObject({ provider: modern.data.id, active: { key: "modern" } });
}, 15000);

test.skipIf(!url)("临时实现的权限下限不能替目标消歧；明确选择生效后停用新目标也不能改投旧实现", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const endpoint = base + "/service-bindings";
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = (version: string) => ({ contract: "docs.read", version, methods: { read } });
  const reader = (version: string, range: string, broken = false) => pack({ key: "reader", name: "阅读", host: "^2", version,
    contributes: { operations: [{ key: "read", method: "GET", ...read }] },
    services: { consumes: { docs: { ...docs(range), optional: true } } } }, broken ? `export function activate(){throw Error('broken')}` :
    `export function activate(){return {handlers:{read:({services})=>services.docs?.read({})??{value:'local'}}}}`);
  const provider = (key: string, version: string, access: "platform" | "authenticated") => pack({ key, name: key, host: "^2", version,
    contributes: {}, services: { provides: { docs: { ...docs(version), access, implements: true } } } },
    `export function activate(){return {services:{docs:{read:()=>({value:'${key}'})}}}}`);
  const { id } = (await fixture.upload(reader("1.0.0", "^1"))).data;
  const linkId = `${id}/docs/docs.read`;
  const state = async () => (await fixture.db.select().from(servicePolicy))[0].policy;
  const select = async (target: string) => {
    const { revision } = (await fixture.host.call(endpoint)).data;
    return fixture.host.call(endpoint, "PUT", { kind: "override", id: linkId, revision, provider: target });
  };
  const value = async () => {
    const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
    return (await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": generation })).data.value;
  };
  await restart();
  const first = (await fixture.upload(provider("first", "1.0.0", "platform"))).data.id;
  const second = (await fixture.upload(provider("second", "2.0.0", "authenticated"))).data.id;
  expect((await fixture.upload(reader("2.0.0", "*", true), 1)).status).toBe(200);
  for (let attempt = 0; attempt < 2; attempt++) {
    await restart();
    expect(await value()).toBe("first");
    expect((await state()).applied[linkId]).toMatchObject({ provider: first, temporary: { access: "platform" } });
    expect((await state()).floors[linkId]).toBeUndefined();
    expect((await state()).pins).toEqual({});
    expect((await fixture.host.call(endpoint)).data.links[0].issue).toBe("ambiguous");
  }
  expect((await fixture.upload(reader("2.0.1", "*"), 2)).status).toBe(200);
  await restart();
  expect(await value()).toBe("local");
  expect((await state()).pins).toEqual({});
  expect((await select(second)).status).toBe(409);
  expect((await select(first)).status).toBe(200);
  await restart();
  expect(await value()).toBe("first");
  // 另一家补齐权限后可以指定，但管理员在重启前又停用了它。
  expect((await fixture.upload(provider("second", "2.0.1", "platform"), 1)).status).toBe(200);
  expect((await select(second)).status).toBe(200);
  expect((await fixture.host.call(base + "/second/selection", "PUT", { digest: null, revision: 2 })).status).toBe(200);
  for (let attempt = 0; attempt < 2; attempt++) {
    await restart();
    expect(await value()).toBe("local");
    const [link] = (await fixture.host.call(endpoint)).data.links;
    expect(link).toMatchObject({ provider: second, status: "degraded" });
    expect(link.active).toBeUndefined();
    expect((await fixture.host.call(base)).data.serviceFailures).toEqual([]);
    expect((await state()).overrides[linkId]).toBe(second);
  }
}, 20000);

for (const disabled of ["temporary", "official", "legacy"] as const) {
  test.skipIf(!url)(`回退后分别清理路由和权限来源：${disabled}，连续重启验证实际 RPC 权限`, async () => {
    await using fixture = await packageHost();
    const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
    const endpoint = base + "/service-bindings";
    const read = { output: z.strictObject({ value: z.string() }) };
    const docs = (version: string) => ({ contract: "docs.read", version, methods: { read } });
    const strict = { access: "platform" as const, requires: ["extension.manage"] };
    const provider = (key: string, version: string) => pack({ key, name: key, host: "^2", version, contributes: {},
      services: { provides: { docs: { ...docs(version), implements: true, ...(key === "weak" ? { access: "authenticated" as const } : strict) } } } },
      `export function activate(){return {services:{docs:{read:()=>({value:'${key}'})}}}}`);
    const reader = (version: string, range: string, broken = false) => pack({ key: "reader", name: "阅读", host: "^2", version,
      contributes: { operations: [{ key: "read", method: "GET", access: "authenticated", ...read }] },
      services: { consumes: { docs: { ...docs(range), optional: true } } } }, broken ? `export function activate(){throw Error('broken')}` :
      `export function activate(){return {handlers:{read:({services})=>services.docs?.read({})??{value:'local'}}}}`);
    const official = (await fixture.upload(provider("official", "1.0.0"))).data.id;
    const { id } = (await fixture.upload(reader("1.0.0", "^1"))).data;
    const link = `${id}/docs/docs.read`;
    const state = async () => (await fixture.db.select().from(servicePolicy))[0].policy;
    const call = async (privileged = true) => {
      const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
      if (!privileged) delete fixture.permissions["extension.manage"];
      try {
        return await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined, { "X-Mothership-Generation": generation });
      } finally { fixture.permissions["extension.manage"] = "all"; }
    };
    await restart();
    expect((await call()).data.value).toBe("official");
    const { revision } = (await fixture.host.call(endpoint)).data;
    expect((await fixture.host.call(endpoint, "PUT", { kind: "override", id: link, provider: null, revision })).status).toBe(200);
    expect((await fixture.upload(provider("official", "2.0.0"), 1)).status).toBe(200);
    const temporary = (await fixture.upload(provider("temporary", "1.0.0"))).data.id;
    const weak = (await fixture.upload(provider("weak", "3.0.0"))).data.id;
    expect((await fixture.upload(reader("2.0.0", "^3", true), 1)).status).toBe(200);
    await restart();
    expect((await call()).data.value).toBe("temporary");
    expect(await call(false)).toMatchObject({ status: 403, error: { code: "PERMISSION_DENIED" } });
    const before = await state();
    expect(before.applied[link].provider).toBe(temporary);
    expect(before.floors[link]).toMatchObject({ provider: official, ...strict });
    if (disabled === "legacy") {
      // 旧版嵌套记录没有正式来源。拆分时不能把它挂在临时提供方上。
      const floor = { ...strict, background: [] };
      const old = { ...before, floors: undefined, applied: { [link]: { provider: temporary, version: "1.0.0", ...floor, fallback: { floor } } } };
      await fixture.db.execute(sql`update console_extension_service_policy set policy = ${JSON.stringify(old)}::jsonb`);
    }
    const removeOfficial = disabled === "official";
    const key = removeOfficial ? "official" : "temporary";
    expect((await fixture.host.call(`${base}/${key}/selection`, "PUT", { digest: null, revision: removeOfficial ? 2 : 1 })).status).toBe(200);
    const after = await state();
    if (removeOfficial) {
      expect(after.floors[link]).toBeUndefined();
      expect(after.applied[link]).toEqual(before.applied[link]);
    } else {
      expect(after.applied[link]).toBeUndefined();
      expect(after.floors[link]).toMatchObject({ provider: disabled === "legacy" ? null : official, ...strict });
    }
    expect((await fixture.upload(reader("2.0.1", "^3"), 2)).status).toBe(200);
    for (let attempt = 0; attempt < 2; attempt++) {
      await restart();
      expect((await call(false)).data.value).toBe(removeOfficial ? "weak" : "local");
      expect((await state()).pins[link]).toBe(removeOfficial ? weak : undefined);
      if (!removeOfficial) expect((await fixture.host.call(endpoint)).data.links[0].diagnostic.params.reason).toBe("PERMISSION");
    }
  }, 20000);
}

test.skipIf(!url)("调用方和提供方同时回退时，等价范围不能把待选择的服务自动接到剩余实现", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = (version: string) => ({ contract: "docs.read", version, methods: { read } });
  const broken = `export function activate(){throw Error('broken')}`;
  const reader = (upgrade: boolean) => pack({ key: "reader", name: "阅读", host: "^2", version: upgrade ? "2.0.0" : "1.0.0",
    contributes: { operations: [{ key: "read", method: "GET", ...read }] },
    services: { consumes: { docs: { ...docs(upgrade ? "^1" : ">=1.0.0 <2.0.0"), optional: true } } } }, upgrade ? broken :
    `export function activate(){return {handlers:{read:({services})=>services.docs?.read({})??{value:'local'}}}}`);
  const provider = (key: string, service: string, upgrade = false) => pack({ key, name: key, host: "^2",
    version: upgrade ? "2.0.0" : "1.0.0", contributes: {}, services: { provides: { docs: { ...docs(service), implements: true } } } },
    upgrade ? broken : `export function activate(){return {services:{docs:{read:()=>({value:'${key}'})}}}}`);
  const { id } = (await fixture.upload(reader(false))).data;
  expect((await fixture.upload(provider("changing", "2.0.0"))).status).toBe(200);
  await restart();
  // 首次启动没有兼容实现，第二次启动同时出现两家，回退后只有 stable 仍兼容。
  expect((await fixture.upload(provider("stable", "1.0.0"))).status).toBe(200);
  expect((await fixture.upload(provider("changing", "1.0.0", true), 1)).status).toBe(200);
  expect((await fixture.upload(reader(true), 1)).status).toBe(200);
  await restart();
  const { items } = (await fixture.host.call(base)).data;
  for (const key of ["reader", "changing"]) {
    const item = items.find((row: { key: string }) => row.key === key);
    expect(item.running).toBeTruthy();
    expect(item.running).not.toBe(item.desired);
  }
  const [link] = (await fixture.host.call(base + "/service-bindings")).data.links;
  expect(link).toMatchObject({ issue: "ambiguous", status: "degraded" });
  expect(link.active).toBeUndefined();
  const { generation } = items.find((row: { id: string }) => row.id === id);
  const reply = await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined,
    { "X-Mothership-Generation": generation });
  expect(reply.data.value).toBe("local");
}, 15000);

test.skipIf(!url)("同批升级增删服务时，按旧版依赖恢复，先后两侧的调用方均能执行", async () => {
  await using fixture = await packageHost();
  const output = z.strictObject({ version: z.string() });
  const methods = { read: { output } };
  const provider = (version: string) => ({ contract: "middle.docs", version, methods });
  const operation = { key: "read", method: "GET" as const, output };
  const broken = `export function activate(){throw Error('failed')}`;
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const consumers = ["alpha", "zulu"];
  const upload = async (key: string, upgrade: boolean) => {
    const version = upgrade ? "2.0.0" : "1.0.0";
    const metadata = { key, version, name: key, host: "^2", contributes: { operations: [operation] } };
    const services = key === "middle" ? { provides: { docs: provider(version) } } : key === "plain"
      ? upgrade ? { provides: { docs: { contract: "plain.docs", version, methods } } } : undefined
      : upgrade ? undefined : { consumes: { docs: provider("^1") } };
    const code = consumers.includes(key) ? `export function activate(){return {handlers:{read:({services})=>services.docs.read({})}}}`
      : `export function activate(){const read=()=>({version:'1.0.0'});return {handlers:{read}${key === "middle" ? ",services:{docs:{read}}" : ""}}}`;
    expect((await fixture.upload(pack({ ...metadata, services }, upgrade ? broken : code), Number(upgrade))).status).toBe(200);
  };
  for (const key of ["middle", "plain", ...consumers]) await upload(key, false);
  await restart();
  const original = (await fixture.host.call(base)).data.items;
  const endpoint = base + "/service-bindings";
  const bindings = async () => (await fixture.host.call(endpoint)).data;
  // 同一契约下，只有移除依赖的调用方变成只读，另一条目标绑定仍可编辑。
  await upload("alpha", true);
  const mixed = await bindings();
  expect(mixed.links).toHaveLength(2);
  expect(mixed.links).toContainEqual(expect.objectContaining({ key: "alpha", runtimeOnly: { reason: "pending", version: "1.0.0" } }));
  const editable = mixed.links.find((link: { key: string }) => link.key === "zulu");
  expect(editable.runtimeOnly).toBeUndefined();
  expect(editable.choices[0].key).toBe("middle");
  for (const key of ["zulu", "plain", "middle"]) await upload(key, true);
  await restart();
  const current = (await fixture.host.call(base)).data.items;
  for (const old of original) {
    const item = current.find((i: { id: string }) => i.id === old.id);
    expect(item).toMatchObject({ running: old.running, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
    expect(item.desired).not.toBe(old.running);
    const result = await fixture.host.call(`/api/v1/extensions/${item.id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": item.generation });
    expect(result.data).toEqual({ version: "1.0.0" });
  }
  const { revision, links } = await bindings();
  expect(links).toHaveLength(2);
  for (const key of consumers) {
    const link = links.find((entry: { key: string }) => entry.key === key);
    expect(link).toMatchObject({ contract: "middle.docs", alias: "docs", version: "^1", optional: false,
      methods: ["read"], choices: [], runtimeOnly: { reason: "rollback", version: "1.0.0" },
      active: { key: "middle", version: "1.0.0", background: [] } });
    expect(link.status).toBeUndefined();
  }
  // 不仅隐藏控件：旧绑定 ID 不能用来改默认、改选或授权，也不能绕过运行期的必选依赖保护。
  for (const kind of ["default", "override", "background"]) {
    expect(await fixture.host.call(endpoint, "PUT", { kind, revision, id: links[0].id, provider: links[0].active.id,
      ...(kind === "background" && { methods: [] }) })).toMatchObject({ status: 409, error: { code: "EXTENSION_SERVICE_CONFLICT" } });
  }
  expect((await bindings()).revision).toBe(revision);
  const disable = (key: string) => fixture.host.call(`${base}/${key}/selection`, "PUT", { digest: null, revision: 2 });
  expect(await disable("middle")).toMatchObject({ status: 409, error: { code: "EXTENSION_SERVICE_REQUIRED" } });
  expect((await disable("alpha")).status).toBe(200);
  expect((await bindings()).links).toMatchObject([{ key: "zulu" }]);
  const repaired = pack({ key: "zulu", version: "2.0.1", name: "zulu", host: "^2", contributes: { operations: [operation] } },
    `export function activate(){return {handlers:{read:()=>({version:'2.0.1'})}}}`);
  expect((await fixture.upload(repaired, 2)).status).toBe(200);
  await restart();
  expect((await bindings()).links).toEqual([]);
  expect((await disable("middle")).status).toBe(200);
}, 15000);

test.skipIf(!url)("两端目标同时失败时恢复原组合，补启新增调用方，但不发布依赖失败版本的实例", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = (version: string) => ({ contract: "library.docs", version, methods: { read } });
  const broken = `export function activate(){throw Error("broken")}`;
  const library = (version: string) => pack({ key: "library", version, name: "文档", host: "^2", contributes: {},
    services: { provides: { docs: docs(version) } } }, version === "2.0.0" ? broken :
    `export function activate(){return {services:{docs:{read:()=>({value:'${version}'})}}}}`);
  const client = (key: string, version: string, range?: string, fail = false) => pack({ key, version, name: key, host: "^2",
    contributes: { operations: [{ key: "read", method: "GET", ...read }] },
    services: range ? { consumes: { docs: docs(range) } } : undefined }, fail ? broken :
    `export function activate(){return {handlers:{read:({services})=>services.docs.read({})}}}`);
  expect((await fixture.upload(library("1.0.0"))).status).toBe(200);
  expect((await fixture.upload(client("editor", "1.0.0", "^1"))).status).toBe(200);
  await restart();
  const states = async () => Object.fromEntries((await fixture.host.call(base)).data.items.map((item: { key: string }) => [item.key, item]));
  const original = await states();
  // 无依赖的过渡版只选中不启动，因此不能取代已生效的 editor 1.0.0。
  expect((await fixture.upload(client("editor", "1.1.0"), 1)).status).toBe(200);
  expect((await fixture.upload(library("2.0.0"), 1)).status).toBe(200);
  expect((await fixture.upload(client("editor", "2.0.0", "^2", true), 2)).status).toBe(200);
  for (const [key, range] of [["alpha", "^1"], ["zulu", "^1"], ["newer", "^2"]])
    expect((await fixture.upload(client(key, "1.0.0", range))).status).toBe(200);
  expect((await fixture.upload(client("invalid", "1.0.0", "^1", true))).status).toBe(200);
  await restart();
  const current = await states();
  for (const key of ["library", "editor"]) {
    expect(current[key]).toMatchObject({ running: original[key].running, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
    expect(current[key].generation).not.toBe(original[key].generation);
  }
  for (const key of ["alpha", "editor", "zulu"]) {
    const { id, generation, failure } = current[key];
    if (key !== "editor") expect(failure).toBeNull();
    expect((await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": generation })).data).toEqual({ value: "1.0.0" });
  }
  expect(current.newer).toMatchObject({ generation: null, failure: { code: "EXTENSION_SERVICE_REQUIRED" } });
  expect(current.invalid).toMatchObject({ generation: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
}, 15000);

test.skipIf(!url)("服务版本不匹配时，提供方回退后两侧的调用方都应运行新版", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = (version: string) => ({ contract: "middle.docs", version, methods: { read } });
  const index = { ...docs("1.0.0"), contract: "index.docs" };
  const middle = (upgrade: boolean) => pack({ key: "middle", name: "文档", host: "^2", version: upgrade ? "2.0.0" : "1.0.0",
    contributes: {}, services: { provides: { docs: docs(upgrade ? "2.0.0" : "1.0.0") }, consumes: upgrade ? { index } : undefined } },
    `export function activate(){return {services:{docs:{read:()=>({value:'${upgrade ? "new" : "old"}'})}}}}`);
  const clients = ["alpha", "zulu"];
  const client = (key: string, upgrade: boolean) => pack({ key, name: key, host: "^2", version: upgrade ? "2.0.0" : "1.0.0",
    contributes: { operations: [{ key: "read", method: "GET", ...read }] }, services: upgrade ? { consumes: { docs: docs("^1") } } : undefined },
    `export function activate(){return {handlers:{read:({services})=>${upgrade ? "services.docs.read({})" : "({value:'local'})"}}}}`);
  expect((await fixture.upload(middle(false))).status).toBe(200);
  for (const key of clients) expect((await fixture.upload(client(key, false))).status).toBe(200);
  await restart();
  expect((await fixture.upload(pack({ key: "index", name: "索引", host: "^2", version: "1.0.0", contributes: {},
    services: { provides: { index } } }, `export function activate(){throw Error('failed')}`))).status).toBe(200);
  expect((await fixture.upload(middle(true), 1)).status).toBe(200);
  for (const key of clients) expect((await fixture.upload(client(key, true), 1)).status).toBe(200);
  await restart();
  const { items } = (await fixture.host.call(base)).data;
  for (const key of clients) {
    const item = items.find((i: { key: string }) => i.key === key);
    expect(item).toMatchObject({ running: item.desired, failure: null });
    expect((await fixture.host.call(`/api/v1/extensions/${item.id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": item.generation })).data).toEqual({ value: "old" });
  }
}, 15000);

test.skipIf(!url)("两端同时失败时不让混搭版本的可选环路或共享分组冲突阻止旧组合恢复", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const methods = { read: { output: z.strictObject({ value: z.string() }) } };
  const docs = { contract: "store.docs", version: "1.0.0", methods };
  const reverse = { contract: "reader.info", version: "2.0.0", methods };
  const broken = `export function activate(){throw Error('broken')}`;
  const serve = `export function activate(){return {services:{docs:{read:()=>({value:'old'})}}}}`;
  const store = (upgrade: boolean) => pack({ key: "store", name: "存储", host: "^2", version: upgrade ? "2.0.0" : "1.0.0",
    contributes: {}, services: { provides: { docs }, consumes: upgrade ? undefined : { info: { ...reverse, optional: true } } } }, upgrade ? broken : serve);
  const reader = (upgrade: boolean) => pack({ key: "reader", name: "阅读", host: "^2", version: upgrade ? "2.0.0" : "1.0.0",
    contributes: { operations: [{ key: "read", method: "GET", ...methods.read }] },
    services: { consumes: { docs }, provides: upgrade ? { info: reverse } : undefined } }, upgrade ? broken :
    `export function activate(){return {handlers:{read:({services})=>services.docs.read({})}}}`);
  const grouped = (key: string, version: string, title?: string) => pack({ key, name: key, host: "^2", version,
    contributes: { groups: title ? [{ key: "shared", title }] : [] },
    services: { provides: { docs: { ...docs, contract: `${key}.docs` } } } }, version === "2.0.0" ? broken : serve);
  expect((await fixture.upload(store(false))).status).toBe(200);
  expect((await fixture.upload(reader(false))).status).toBe(200);
  for (const key of ["chart", "report"]) expect((await fixture.upload(grouped(key, "1.0.0", "数据分析"))).status).toBe(200);
  await restart();
  const original = (await fixture.host.call(base)).data.items;
  // 先移除反向可选边；过渡分组只选中不启动，两个已发布版本始终彼此兼容。
  expect((await fixture.upload(store(true), 1)).status).toBe(200);
  expect((await fixture.upload(reader(true), 1)).status).toBe(200);
  expect((await fixture.upload(grouped("chart", "1.1.0"), 1)).status).toBe(200);
  expect((await fixture.upload(grouped("report", "2.0.0", "数据中心"), 1)).status).toBe(200);
  expect((await fixture.upload(grouped("chart", "2.0.0", "数据中心"), 2)).status).toBe(200);
  await restart();
  const current = (await fixture.host.call(base)).data.items;
  for (const old of original) {
    const item = current.find((i: { id: string }) => i.id === old.id);
    expect(item).toMatchObject({ running: old.running, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
    expect(item.desired).not.toBe(old.running);
    if (old.key === "reader") expect((await fixture.host.call(`/api/v1/extensions/${item.id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": item.generation })).data).toEqual({ value: "old" });
  }
}, 15000);

test.skipIf(!url)("补启的调用方失败后重算，不释放已经握手且可用的旧版去试尚未启动的目标", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const methods = { read: { output: z.strictObject({ value: z.string() }) } };
  const service = (key: string, version: string) => ({ contract: key + ".docs", version, methods });
  const serve = `export function activate(){const read=()=>({value:'old'});return {services:{docs:{read}},handlers:{read}}}`;
  const broken = `export function activate(){throw Error('broken')}`;
  const provider = (key: string, version: string) => pack({ key, name: key, version, host: "^2",
    contributes: { operations: [{ key: "read", method: "GET", ...methods.read }] },
    services: { provides: { docs: service(key, version) },
      consumes: key === "reader" && version === "2.0.0" ? { index: service("index", "^1") } : undefined } },
    version === "1.0.0" ? serve : broken);
  for (const key of ["reader", "index"]) expect((await fixture.upload(provider(key, "1.0.0"))).status).toBe(200);
  await restart();
  const original = (await fixture.host.call(base)).data.items;
  // 中间版只选中不启动；目标 reader 需要旧 index，新增 client 又需要旧 reader。
  expect((await fixture.upload(pack({ key: "reader", name: "阅读", host: "^2", version: "1.1.0",
    contributes: { directory: true } }), 1)).status).toBe(200);
  expect((await fixture.upload(provider("index", "2.0.0"), 1)).status).toBe(200);
  expect((await fixture.upload(provider("reader", "2.0.0"), 2)).status).toBe(200);
  expect((await fixture.upload(pack({ key: "client", name: "客户端", host: "^2", version: "1.0.0",
    contributes: { operations: [{ key: "read", method: "GET", ...methods.read }] },
    services: { consumes: { reader: service("reader", "^1") } } }, broken))).status).toBe(200);
  await restart();
  const current = (await fixture.host.call(base)).data.items;
  expect(current.find((item: { key: string }) => item.key === "client"))
    .toMatchObject({ running: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
  for (const old of original) {
    const item = current.find((candidate: { id: string }) => candidate.id === old.id);
    expect(item).toMatchObject({ running: old.running, failure: { code: old.key === "reader" ? "EXTENSION_SERVICE_REQUIRED" : "EXTENSION_ACTIVATION_FAILED" } });
    expect((await fixture.host.call(`/api/v1/extensions/${item.id}/operations/read`, "GET", undefined,
      { "X-Mothership-Generation": item.generation })).data).toEqual({ value: "old" });
  }
}, 15000);

test.skipIf(!url)("组织或个人配置损坏时拒绝回退，修复后可重试，显式停用后不再恢复", async () => {
  await using fixture = await packageHost();
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const state = async () => (await fixture.host.call(base)).data.items[0];
  const packageFor = (version: string) => pack({ key: "reader", version, name: "阅读", host: "^2",
    contributes: { pages: [{ key: "home", title: "阅读设置", access: "authenticated" }] },
    config: { team: { type: "string", title: "组织", scope: "organization" }, personal: { type: "string", title: "个人", scope: "user" } },
    services: { provides: { docs: { contract: "reader.docs", version, methods: { get: { output: z.strictObject({}) } } } } },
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
    await fixture.db.execute(sql`update console_extension_config set sealed=${saved!.sealed} where installation_id=${id} and scope=${scope}`);
    await restart();
    expect(await state()).toMatchObject({ desired, running, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
  }
  const select = (revision: number, digest: string | null) => fixture.host.call(`${base}/reader/selection`, "PUT", { revision, digest });
  expect((await select(2, null)).status).toBe(200);
  await restart();
  expect((await select(3, desired)).status).toBe(200);
  await restart();
  expect(await state()).toMatchObject({ generation: null, running: null, failure: { code: "EXTENSION_ACTIVATION_FAILED" } });
}, 15000);

test.skipIf(!url)("计划取消后，跨 Worker 调用的内置服务尚未结束时不释放任务槽", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const output = z.strictObject({});
  const wait = { contract: "mothership.barrier", version: "1.0.0", background: ["wait"], methods: { wait: { output } } };
  const relay = { ...wait, contract: "relay.wait" };
  const gate = exposeServices("barrier", { provides: { gate: wait } }, {
    gate: { async wait() { entered.resolve(); await release.promise; return {}; } },
  }, actor => actor === null);
  await using fixture = await packageHost([gate]);
  expect((await fixture.upload(pack({ key: "relay", host: "^2", version: "1.0.0", name: "转发", contributes: {},
    services: { provides: { relay }, consumes: { gate: wait } } },
  `export function activate(){return {services:{relay:{wait:({services})=>services.gate.wait({})}}}}`))).status).toBe(200);
  const job = pack({ key: "jobs", name: "任务", host: "^2", version: "1.0.0", services: { consumes: { relay } },
    capabilities: { scheduler: { purpose: "执行任务" } }, contributes: {
      schedules: [{ key: "daily", cron: "0 8 * * *", title: "每日" }],
      operations: [{ key: "status", method: "GET", output: z.strictObject({ stopped: z.boolean() }) }],
    } }, `export function activate(){const stopped=Promise.withResolvers();return {handlers:{status:()=>stopped.promise},schedules:{
      async daily({services}){try{await services.relay.wait({})}finally{stopped.resolve({stopped:true})}}
    }}}`);
  const { id } = (await fixture.upload(job)).data;
  const endpoint = base + "/service-bindings";
  for (const key of ["jobs", "relay"]) {
    const { links, revision } = (await fixture.host.call(endpoint)).data;
    const link = links.find((l: { key: string }) => l.key === key);
    expect((await fixture.host.call(endpoint, "PUT", { id: link.id, kind: "background", provider: link.provider, revision, methods: ["wait"] })).status).toBe(200);
  }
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

test.skipIf(!url)("下游握手失败只回退必要的升级；无关绑定不改变失败诊断，修复后恢复目标", async () => {
  const methods = { get: { output: z.strictObject({ result: z.string() }) } };
  const index = { contract: "index.read", version: "1.0.0", methods };
  const search = { contract: "search.read", version: "1.0.0", methods };
  const client = exposeServices("reports", { consumes: { search } }, {}, () => false);
  const stable = { contract: "mothership.stable", version: "1.0.0", methods };
  const healthy = exposeServices("stable", { provides: { stable } }, { stable: { get: () => ({ result: "ok" }) } }, () => true);
  await using fixture = await packageHost([client, healthy]);
  const restart = async () => { await fixture.host.close(); fixture.host = await fixture.boot(); };
  const invoke = async () => (await fixture.host.clients(client, new Request(origin))).search.get({});
  const endpoint = base + "/service-bindings";
  const overview = async () => (await fixture.host.call(endpoint)).data;
  const state = async () => (await fixture.host.call(base)).data.items.find((item: { key: string }) => item.key === "search");
  const searchPackage = (upgrade: boolean) => pack({ key: "search", version: upgrade ? "2.0.0" : "1.0.0", name: "检索", host: "^2",
    contributes: {}, services: { provides: { search }, consumes: upgrade ? { index, stable } : { stable } },
  }, `export function activate(){return {services:{search:{get:({services})=>${upgrade ? "services.index.get({})" : "({result:'old'})"}}}}}`);
  const indexPackage = (broken: boolean) => pack({ key: "index", version: broken ? "1.0.0" : "1.0.1", name: "索引", host: "^2",
    contributes: {}, services: { provides: { index } },
  }, `export function activate(){return {services:{index:{${broken ? "wrong" : "get"}:()=>({result:'new'})}}}}`);
  expect((await fixture.upload(searchPackage(false))).status).toBe(200);
  await restart();
  const original = (await state()).running;
  expect(await invoke()).toEqual({ result: "old" });
  expect((await fixture.upload(indexPackage(true))).status).toBe(200);
  expect((await fixture.upload(searchPackage(true), 1)).status).toBe(200);
  const desired = (await state()).desired;
  for (let i = 0; i < 2; i++) {
    await restart();
    expect(await state()).toMatchObject({ running: original, desired,
      failure: { code: "EXTENSION_SERVICE_REQUIRED", params: { reason: "PROVIDER", contract: "index.read", services: "index" } } });
    expect(await invoke()).toEqual({ result: "old" });
  }
  // 模拟上次暂存进程遗留未完成的清理。此轮只能撤销代次，不能丢掉下轮的回退依据。
  const { id } = await state();
  await fixture.db.execute(sql`update console_extension set runtime_cleanup='{"retries":3,"failure":"storage"}'::jsonb where id=${id}`);
  await restart();
  expect(await state()).toMatchObject({ desired, running: null, generation: null, runtimeCleanup: { failure: "storage" } });
  fixture.permissions["extension.restart"] = "all";
  expect((await fixture.host.call(`${base}/${id}/cleanup-retries`, "POST", { revision: 2 })).data.pending).toBe(false);
  expect((await state()).generation).toBeNull();
  await restart();
  expect(await state()).toMatchObject({ running: original, desired, failure: { code: "EXTENSION_SERVICE_REQUIRED" } });
  expect(await invoke()).toEqual({ result: "old" });
  const { revision, links } = await overview();
  expect(links.find((l: { alias: string }) => l.alias === "stable").status).toBeUndefined();
  expect((await fixture.host.call(base)).data.serviceFailures).not.toContain("search/stable");
  const other = links.find((link: { key: string }) => link.key === "reports");
  expect((await fixture.host.call(endpoint, "PUT", { revision, id: other.id, kind: "override", provider: other.provider })).status).toBe(200);
  const dependency = async () => (await overview()).links.find((link: { alias: string }) => link.alias === "index");
  expect((await state()).pendingProvider).toBeUndefined();
  expect(await dependency()).toMatchObject({ status: "failed", diagnostic: { code: "EXTENSION_ACTIVATION_FAILED" } });
  expect((await fixture.upload(indexPackage(false), 1)).status).toBe(200);
  expect((await state()).pendingProvider).toBe("index");
  expect(await dependency()).toMatchObject({ status: "pending", previousFailure: { code: "EXTENSION_ACTIVATION_FAILED" } });
  await restart();
  expect(await state()).toMatchObject({ running: desired, failure: null });
  expect(await invoke()).toEqual({ result: "new" });
}, 15000);

test.skipIf(!url)("同一契约有两条必选绑定，修改另一条不能把首次失败标记为已修复", async () => {
  await using fixture = await packageHost();
  const lookup = { contract: "docs.read", version: "1.0.0", methods: { get: { output: z.strictObject({}) } } };
  for (const key of ["alpha", "beta"]) {
    const bytes = pack({ key, name: key, host: "^2", version: "1.0.0", contributes: {},
      services: { provides: { docs: { ...lookup, implements: true } } },
    }, `export function activate(){return {services:{docs:{get:()=>({})}}}}`);
    expect((await fixture.upload(bytes)).status).toBe(200);
  }
  const client = pack({ key: "reader", name: "阅读", host: "^2", version: "1.0.0",
    services: { consumes: { first: lookup, second: lookup } },
    contributes: { operations: [{ key: "get", method: "POST", ...lookup.methods.get }] },
  }, `export function activate(){return {handlers:{get:({services})=>services.first.get({})}}}`);
  expect((await fixture.upload(client)).status).toBe(200);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const endpoint = base + "/service-bindings";
  const { revision, links: [first, second] } = (await fixture.host.call(endpoint)).data;
  const reader = async () => (await fixture.host.call(base)).data.items.find((i: { key: string }) => i.key === "reader");
  expect((await reader()).failure.params.reason).toBe("AMBIGUOUS");
  const saved = await fixture.host.call(endpoint, "PUT", { revision, kind: "override", id: second.id, provider: second.choices[0].id });
  expect(saved.status).toBe(200);
  expect((await reader()).pendingProvider).toBeUndefined();
  expect((await fixture.host.call(endpoint, "PUT", { revision: saved.data.revision, kind: "override", id: first.id, provider: first.choices[1].id })).status).toBe(200);
  expect((await reader()).pendingProvider).toBe(first.choices[1].key);
});

test.skipIf(!url)("组织 RPC 不能指定其他组织、绕过方法权限或交付旧代次结果", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const gate = { contract: "mothership.gate", version: "1.0.0", methods: { wait: { output: z.strictObject({}) } } };
  const blocker = exposeServices("gate", { provides: { gate: { ...gate, access: "organization" } } }, {
    gate: { async wait() { entered.resolve(); await release.promise; return {}; } },
  }, actor => !!actor?.member);
  const lookup = { contract: "org.lookup", version: "1.0.0", methods: { read: {
    input: z.strictObject({ organizationId: z.string() }), output: z.strictObject({ id: z.string() }),
  } } };
  const caller = exposeServices("audit", { consumes: { lookup } }, {}, () => false);
  await using fixture = await packageHost([caller, blocker]);
  const bytes = pack({ key: "org", name: "组织", host: "^2", version: "1.0.0", contributes: {},
    services: { consumes: { gate }, provides: { org: { ...lookup, access: "organizationAdmin" } } },
  }, `export function activate(){return {services:{org:{async read({actor,services}){
    await services.gate.wait({});return {id:actor.organizationId};
  }}}}}`);
  expect((await fixture.upload(bytes)).status).toBe(200);
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const api = await fixture.host.clients(caller, new Request(origin), fixture.team);
  await expect(api.lookup.read({ organizationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  fixture.session.teamAdmin = false;
  await expect(api.lookup.read({ organizationId: fixture.team })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  fixture.session.teamAdmin = true;
  const result = api.lookup.read({ organizationId: fixture.team });
  try {
    await Promise.race([entered.promise, result.then(() => { throw Error("RPC 未进入授权检查即返回"); })]);
    await fixture.db.update(installation).set({ generation: crypto.randomUUID() });
  } finally { release.resolve(); }
  await expect(result).rejects.toMatchObject({ code: "EXTENSION_SERVICE_UNAVAILABLE" });
});

test.skipIf(!url)("最后一次 RPC 返回后撤销会话、操作权限、成员或安装代次，普通响应不能交付私有结果", async () => {
  const read = { output: z.strictObject({ value: z.string() }) };
  const docs = { contract: "mothership.docs.read", version: "1.0.0", methods: { read } };
  const source = exposeServices("docs", { provides: { docs: { ...docs, access: "organization" } } }, {
    docs: { read: () => ({ value: "private-result" }) },
  }, actor => !!actor?.member);
  await using fixture = await packageHost([source]);
  const bytes = pack({ key: "reader", name: "阅读", version: "1.0.0", host: "^2",
    capabilities: { storage: { default: { purpose: "读取标记", permissions: ["read"] } } },
    services: { consumes: { docs } }, contributes: { operations: [
      { key: "read", method: "GET", access: "organizationAdmin", storage: "default", ...read },
    ] } }, `export function activate(){return {handlers:{async read({services,storage}){
      const result=await services.docs.read({});await storage.exists('marker');return result;
    }}}}`);
  const { id } = (await fixture.upload(bytes)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const { generation } = (await fixture.host.call(base)).data.items[0];
  const call = () => fixture.host.call(`/api/v1/extensions/${id}/operations/read?organizationId=${fixture.team}`, "GET", undefined,
    { "X-Mothership-Generation": generation });
  expect((await call()).data.value).toBe("private-result");
  const membership = fixture.identity.membership;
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
  const docs = { contract: "mothership.docs.read", version: "1.0.0", methods: { read: { input: z.strictObject({ id: z.string() }), output } } };
  const summary = { contract: "middle.summary", version: "1.0.0", methods: { get: { output } } };
  let revoked = "", calls = 0;
  const owner = exposeServices("owner", { provides: { docs } }, { docs: { read: () => ({ value: "original" }) } },
    (_, _alias, _method, input) => revoked !== "owner" || input.id !== "first", [docs.contract]);
  const alternate = exposeServices("alternate", { provides: { docs } }, { docs: { read({ input }) {
    calls++;
    const value = input.id;
    input.id = "public"; // 处理器对工作副本的修改不能改变复核目标。
    return { value };
  } } }, (_, _alias, _method, input) => revoked !== "alternate" || input.id !== "second");
  await using fixture = await packageHost([owner, alternate]);
  const middle = pack({ key: "middle", name: "汇总", version: "1.0.0", host: "^2", contributes: {},
    services: { provides: { summary }, consumes: { docs } } }, `export function activate(){return {services:{summary:{async get({services}){
      const a=await services.docs.read({id:'first'});const b=await services.docs.read({id:'second'});return {value:a.value+':'+b.value};
    }}}}}`);
  const reader = pack({ key: "reader", name: "阅读", version: "1.0.0", host: "^2", services: { consumes: { summary } },
    capabilities: { storage: { default: { purpose: "读取标记", permissions: ["read"] } } },
    contributes: { operations: [{ key: "read", method: "GET", storage: "default", output }] } },
    `export function activate(){return {handlers:{async read({services,storage}){
      const result=await services.summary.get({});await storage.exists('marker');return result;
    }}}}`);
  expect((await fixture.upload(middle)).status).toBe(200);
  const endpoint = base + "/service-bindings";
  const { revision, links: [link] } = (await fixture.host.call(endpoint)).data;
  expect((await fixture.host.call(endpoint, "PUT", { kind: "override", revision, id: link.id, provider: alternate.id })).status).toBe(200);
  const { id } = (await fixture.upload(reader)).data;
  await fixture.host.close();
  fixture.host = await fixture.boot();
  const { generation } = (await fixture.host.call(base)).data.items.find((item: { id: string }) => item.id === id);
  for (const change of ["", "owner", "alternate", ""]) {
    revoked = "";
    calls = 0;
    fixture.objectStore.head = async () => { revoked = change; return null; };
    const result = await fixture.host.call(`/api/v1/extensions/${id}/operations/read`, "GET", undefined, { "X-Mothership-Generation": generation });
    expect(calls).toBe(2);
    if (change) {
      expect(result).toMatchObject({ status: 403, error: { code: "PERMISSION_DENIED" } });
      expect(result.text).not.toContain("first:second");
    } else expect(result.data.value).toBe("first:second");
  }
}, 15000);

test.skipIf(!url)("Worker 只接受宿主身份，不接收环境密钥或未声明能力，重试绑定权限和代次", async () => {
  await using fixture = await packageHost();
  const page = { key: "home", title: "测试", access: "authenticated" as const };
  const web = "export function register(){}";
  const bytes = pack({ key: "worker-test", name: "进程", version: "1.0.0", host: "^2",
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
  expect((await fixture.upload(pack({ key: "web-only", name: "页面", host: "^2", version: "1.0.0",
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
      const replacement = pack({ key: active.key, name: "页面", version: "2.0.0", host: "^2",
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
  expect((await f.catalog()).data[0].id).toBe(item.id);
  expect((await f.host.call(base + "/appearance")).data.name).toBe("青屿协作");
  expect((await asset()).status).toBe(200);
  expect(await read()).toMatchObject({ status: 403, error: { code: "EXTENSION_DISABLED" } });
  expect(await f.host.registry()).toEqual([]);
  delete f.permissions["extension.read"];
  expect((await asset()).status).toBe(403);
  expect((await f.catalog()).data).toEqual([]);
});

test.skipIf(!url)("停用回滚保留流与进程，提交后丢失回执仍关闭流、释放进程并允许重启", async () => {
  await using f = await packageHost();
  const bytes = pack({ key: "watch", name: "观察", version: "1.0.0", host: "^2", contributes: { operations: [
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

async function fileOperations(f: Awaited<ReturnType<typeof packageHost>>) {
  const bytes = pack({ key: "late", name: "文件", version: "1.0.0", host: "^2",
    capabilities: { storage: { default: { purpose: "文件", permissions: ["read", "write", "delete"] } } },
    contributes: { operations: [{ key: "file", method: "POST", storage: "default", input: z.strictObject({ action: z.string() }),
      output: z.strictObject({ value: z.string(), exists: z.boolean(), paths: z.string() }) }] } },
    `export function activate(){return {handlers:{async file({storage,input:{action}}){
      if(action==='delete') await storage.delete('x');
      else if(action!=='read') await storage.write('x',action);
      return {value:await storage.read('x')??'missing',exists:await storage.exists('x'),paths:(await storage.list()).join(',')};
    }}}}`);
  const { id } = (await f.upload(bytes)).data;
  const legacy = `console-extension-data/${id}/x`;
  f.objects.set(legacy, Buffer.from("legacy"));
  const status = async () => (await f.host.call(base)).data.items[0];
  const file = async (action: string) => f.host.call(`/api/v1/extensions/${id}/operations/file`, "POST", { action },
    { "X-Mothership-Generation": (await status()).generation });
  await f.host.close();
  f.host = await f.boot();
  expect((await file("read")).data).toEqual({ value: "legacy", exists: true, paths: "x" });
  return { file, status };
}

test.skipIf(!url)("并发覆盖旧路径与索引对象时 GET、HEAD 跟随新指针，真实删除仍返回缺失", async () => {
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
  const historical = { ...manifest, server: { runtime: "worker", contract: 1 } };
  await fixture.upload(await example("langfuse", "2.1.0"));
  await fixture.host.close();
  fixture.host = await fixture.boot();
  await fixture.db.insert(artifact).values({ key, version, digest, manifest: historical });
  const status = async () => (await fixture.host.call(base)).data.items[0];
  const { revision, desired, running, generation } = await status();
  expect(running).toBeTruthy();
  const result = await fixture.host.call(`${base}/${key}/selection`, "PUT", { revision, digest });
  expect(result).toMatchObject({ status: 422, error: { code: "EXTENSION_CONTRACT_INVALID" } });
  expect(await status()).toMatchObject({ revision, desired, running, generation,
    history: [{ digest, available: false }, { digest: running, available: true }] });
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
  expect(result).toMatchObject({ status: 422, error: { code: "EXTENSION_CONTRACT_INVALID" } });
  expect(await modelInstallations(fixture.db, [row.id])).toMatchObject([
    { id: row.id, key, installationRevision: 1, installed: false, active: false },
  ]);
  expect((await fixture.host.call(base)).data.items[0]).toMatchObject({ desired: null, history: [{ available: false }] });
});

test.skipIf(!url)("组织和个人配置在预检、确认和等待切版时均须兼容目标版本", async () => {
  await using fixture = await packageHost();
  const build = (version: string, max: number) => pack({
    key: "limits", name: "限额", version, host: "^2",
    config: {
      personal: { title: "个人", type: "number", scope: "user", max },
      shared: { title: "组织", type: "number", scope: "organization", max },
      limit: { title: "平台", type: "number", max },
    },
    contributes: { pages: [{ key: "home", title: "限额", access: "authenticated" }],
      operations: [{ key: "raise", method: "PUT", output: z.strictObject({}) }] },
  }, `export function activate() { return { handlers: {
    async raise({config}) { await config.update(0, {limit:10}); return {}; }
  } } }`, "export function register(){}");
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
  expect((await fixture.host.call(url + "/operations/raise", "PUT", {}, headers)).status).toBe(409);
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
  const bytes = pack({ key: "rotation", name: "轮换", version: "1.0.0", host: "^2",
    config: { endpoint: { title: "地址", type: "string" }, token: { title: "凭据", type: "secret" } },
    capabilities: { scheduler: { purpose: "检查配置" } },
    contributes: { pages: [{ key: "home", title: "轮换" }],
      schedules: [{ key: "daily", title: "轮换", cron: "0 8 * * *" }],
      operations: [
        { key: "rotate", method: "PUT", output: z.strictObject({ consistent: z.boolean() }) },
        { key: "read", method: "GET", output: z.strictObject({ current: z.boolean() }) },
      ] },
  }, `export function activate(){
    const started = Promise.withResolvers(), changed = Promise.withResolvers();
    return { schedules: { async daily({config,secrets}) {
      const {values} = await config.read();
      started.resolve(); await changed.promise;
      if(values.endpoint !== 'old' || await secrets.get('token') !== 'previous') throw Error('混用修订');
    } }, handlers: {
      async rotate({config,secrets}) {
        await started.promise;
        const {revision,values} = await config.read();
        try { await config.update(revision,{endpoint:'new',token:'next'}); } finally { changed.resolve(); }
        return {consistent:values.endpoint==='old' && await secrets.get('token')==='previous' && (await config.read()).revision===revision};
      },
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
    fixture.host.call(path + "/operations/rotate", "PUT", {}, headers),
  ]);
  expect(rotation.data).toEqual({ consistent: true });
  expect((await fixture.host.call(path + "/operations/read", "GET", undefined, headers)).data).toEqual({ current: true });
});

test.skipIf(!url)("配置隔离、修订、密钥脱敏、混合生效和非法输出", async () => {
  await using fixture = await packageHost();
  const { session, team, permissions, boot, upload, catalog } = fixture;
  const scoped = pack(defineExtension({ key: "scoped", name: "配置", version: "1.0.0", host: "^2",
    config: {
      region: { title: "区域", type: "select", options: ["a", "b"], default: "a", apply: "restart" },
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
      { key: "change", method: "PUT", output: z.strictObject({}) },
    ] },
  }), `export function activate(){return {handlers:{
    async read({config}){const {region,size}=(await config.read()).values;return {region,size}}, invalid(){return {answer:1}},
    async change({config}) {
      const {values, revision} = await config.read();
      values.flags.push("x"); values.defaults.push("x"); values.data.nested.value = 0;
      await config.update(revision, {size: 4, region: "b"}); return {};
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
  expect((await fixture.host.call(configBase + "/operations/change", "PUT", {}, first)).status).toBe(200);
  const saved = await form("platform");
  expect(saved.data.values).toEqual({ size: 4, region: "b", flags: ["x"], defaults: ["y"], data: { nested: { value: 1 } } });
  expect(saved.data.pending).toEqual(["region"]);
  expect(saved.text).not.toContain("opaque");
  const invalidOutput = (await fixture.host.call(configBase + "/operations/invalid", "GET", undefined, first)).error;
  expect(invalidOutput).toMatchObject({ code: "EXTENSION_CONTRACT_INVALID", details: { params: { location: "output.answer" } } });
  expect(invalidOutput.details.location).toBeUndefined();
  expect((await fixture.host.call(configBase + "/operations/read", "GET", undefined, first)).data).toEqual({ region: "a", size: 4 });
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
    const conflict = pack({ name: "品牌", key: "another-brand", host: "^2", version: "1.0.0", contributes: { appearance: { name: "Other" } } });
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
      await type.run({ definition: { template: "v1 {period}" }, input: { period: "2026" }, signal: new AbortController().signal }),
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
      fixture.host.call(prefix + "/operations/settings", "PUT", { project: "demo", secretKey: "opaque", revision: 0 }, h);
    const read = (generation: string) =>
      fixture.host.call(prefix + "/operations/status", "GET", undefined, { "X-Mothership-Generation": generation });
    delete permissions["extension.configure"];
    expect((await write()).status).toBe(403);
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
    expect(await fixture.host.registry(undefined, actor)).toEqual([]);
    expect((await catalog()).data).toEqual([]);
    expect((await fixture.host.call("/api/v1/extensions/" + bound.id + "/assets/" + bound.digest)).status).toBe(403);

    // 单独发布页签，确保模块下载不能依靠同包其他页面的权限通过。
    const tabs = pack({ name: "页签", key: "observer", version: "1.0.0", host: "^2", contributes: { slots: [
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
    const storage = requires.length ? "default" : undefined;
    return pack({ name: key, key, version, host: "^2", capabilities: storage ? { storage: { default: { purpose: "文件", permissions: ["read", "write", "delete"] } } } : undefined, contributes: {
      pages: [{ key: "home", title: "资料", access: "authenticated" }],
      operations: [
        { key: "save", storage, method: "PUT", input: z.strictObject({ text: z.string() }), output: z.strictObject({}) },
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
      ...(text !== undefined && { method: "PUT", body: { text } }),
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
    name: "入口", key: "portal", host: "^2", version: "1.0.0", contributes: {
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
      { key: "settings", method: "PUT", output: z.strictObject({}) },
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
    update: async ({config}) => { await config.update(0, {}); return {}; }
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
    expect((await upload(pack({ name: "团队", key: "team-only", version: "1.0.0", host: "^2", contributes: { pages: [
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
  expect((await call("settings", org, {}, "PUT")).status).toBe(403);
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
  expect((await request(runtime, operations + "settings", { cookie: personalCookie, headers, body: {}, method: "PUT" })).status).toBe(403);
  expect((await request(runtime, operations + "publish" + other, { cookie: personalCookie, headers, body: {} })).status).toBe(403);
  expect((await call("config")).status).toBe(403);
  expect((await call("update", "", {})).status).toBe(403);
  expect((await call("settings", "", {}, "PUT")).status).toBe(403);
  const body = { query: "首页" };
  expect((await (await request(runtime, operations + "search", { cookie: personalCookie, headers, body })).json()).data).toEqual({ matched: true });
  expect((await call("search", "", { ...body, memberId: scope.memberId })).status).toBe(422);
  expect((await request(runtime, operations + "search", { headers, body })).status).toBe(401);
  expect((await request(runtime, operations + "search", { headers: { ...headers, Origin: "https://other.test" }, cookie: member, body })).status).toBe(403);
}, 15000);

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
  let beforeHeaders: { started: () => void; cancelled: () => void; released: () => void } | undefined;
  let restarted = Promise.withResolvers<void>();
  let blockedDelete: Record<"arrived" | "gate" | "done", ReturnType<typeof Promise.withResolvers<void>>> | undefined;
  const streams = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const delta = (content: string) => encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content, reasoning_content: "private" } }] })}\r\n\r\n`);
  const released = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  function settle(index: number) {
    const stream = streams.get(index)!;
    stream.enqueue(delta("好"));
    stream.enqueue(encoder.encode('data: {"usage":{"prompt_tokens":4,"completion_tokens":3,"total_tokens":7,"prompt_tokens_details":{"cached_tokens":2}}}\n\ndata: [DONE]\n\n'));
    spend.set(String(calls[index].user), (index + 1) * 2);
    stream.close();
  }
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const { pathname, searchParams } = new URL(req.url);
    const user = searchParams.get("user_id");
    if (pathname === "/v2/user/info") return Response.json({ user_id: user, spend: spend.get(user!) ?? 0 });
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
      return Response.json({ choices: [{ message: { content: "已回答" } }], debug: "private" });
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
    management: { secret, directory: identity.directory, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      runtimeReference: () => null, runtimeScope: async () => null } });
  const deps = { db, identity, secret, origin, models: models.extensions, objectStore: archiveStore(new Map()),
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
  const bytes = pack({ name: "对话", key: "chat-test", version: "1.0.0", host: "^2",
    capabilities: { models: { chat: { name: "对话", purpose: "回答问题", type: "chat", stream: true } }, storage: { default: { purpose: "文件", permissions: ["read", "write", "delete"] } }, scheduler: { purpose: "摘要" } }, contributes: {
    schedules: [{ key: "daily", storage: "default", title: "每日摘要", cron: "0 2 * * *" }, { key: "first", title: "只读首段", cron: "0 3 * * *" }],
    pages: [{ key: "home", title: "测试", area: "work", access: "authenticated" }], operations: [
      { key: "ask", method: "POST", access: "authenticated", input: z.strictObject({ id: z.string(), extra: z.boolean() }), output: z.strictObject({ content: z.string() }) },
      { key: "live", method: "POST", stream: true, access: "authenticated", input: z.strictObject({ id: z.string() }), output: z.strictObject({ content: z.string() }) },
      { key: "info", method: "GET", access: "authenticated", output: z.strictObject({ exposed: z.boolean() }) },
    ] } }, `export function activate() { return {handlers:{
      ask: ({models,input}) => models.chat({modelId:input.id,messages:[{role:"user",content:"你好"}],...(input.extra ? {user:"fake"} : {})}),
      async *live({models,input}) {
        yield {content:"开始"};
        yield* models.stream({modelId:input.id,messages:[{role:"user",content:"你好"}]});
      },
      info: ({models}) => ({exposed: !!models})
    }, schedules: { async daily({models,storage,actor}) {
      if (actor) throw Error("不应借用用户身份");
      const {content}=await models.chat({modelId:"${taskModelId}",messages:[{role:"user",content:"每日摘要"}]});
      await storage.write("summary",content);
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
  expect((await ask(true)).status).toBe(422);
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
  await expect(daily()).rejects.toThrow("模型调用失败");
  expect((await ask()).status).toBe(503);
  expect((await adjustOK(2, true)).paused).toBe(true);
  expect((await ask()).status).toBe(503);
  expect((await grant(2, [], null)).status).toBe(200);
  await adjustOK(2);
  expect((await ask()).status).toBe(503);
  expect(await (await live()).text()).toContain("event: error");
  expect(keys).toHaveLength(0);
  expect((await grant(3, [id])).status).toBe(200);
  expect((await grant(4)).status).toBe(200);
  expect((await (await ask()).json()).data).toEqual({ content: "已回答" });
  const user = "mothership-extension:" + id;
  expect(keys[0]).toMatchObject({ user_id: user, models: [`mothership-model-${model.id}-r1`], duration: "2m" });
  expect(calls[0]).toMatchObject({ user, stream: false, messages: [{ role: "user", content: "你好" }] });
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
  settle(1);
  expect((await complete.read()).value).toBe('event: chunk\ndata: {"content":"好"}\n\n');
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
  expect((await revoked.read()).value).toBe("event: error\ndata: {}\n\n");
  expect((await revoked.read()).done).toBe(true);
  expect(deleted).toBe(3);
  settle(3);
  await released[2].promise;
  expect((await get("extension-quotas"))[0].used).toBe(6);
  await expect(daily()).rejects.toThrow("模型调用失败");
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
  await daily();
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
  await db.insert(artifact).values({ key, version: manifest.version, digest, manifest: { ...manifest, key, capabilities: { models: {} } } });
  expect(await modelInstallations(db)).toEqual([]);
  await db.update(installation).set({ desired: null, running: null, generation: null });
  expect(await modelInstallations(db, [row.id])).toEqual([]);
});

test.skipIf(!url)("清单不兼容的模型扩展在加载失败及停用后均不能新增授权，历史授权可撤销", async () => {
  await using f = await packageHost();
  const { db } = f;
  const { identity, cookie, request } = await enterpriseFixture(db);
  const models = createModelsModule({ db, identity, access: async () => null, gateway: null,
    management: { secret: crypto.randomUUID(), directory: identity.directory, extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
      runtimeReference: () => null, runtimeScope: async () => null } });
  const app = createApp(models.plugin);
  const key = "incompatible-models", digest = "c".repeat(64);
  const { manifest } = unpack(pack({ key, version: "1.0.0", name: "历史", host: "^2",
    capabilities: { models: { chat: { name: "对话", purpose: "摘要", type: "chat", stream: false } } },
    contributes: { operations: [{ key: "ask", method: "POST", output: z.strictObject({}) }] },
  }, "export function activate(){return {handlers:{ask(){return {}}}}}"));
  const historical = { ...manifest, server: { runtime: "worker", contract: 1 } };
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
  const v1 = pack({ name: "历史", key: "history-test", version: "1.0.0", host: "^2", capabilities: { models: { chat: { name: "对话", purpose: "回答问题", type: "chat", stream: true } } }, contributes: {
    pages: [{ key: "home", title: "测试", area: "work", access: "authenticated" }],
    operations: [{ key: "ask", method: "POST", access: "authenticated", input: z.strictObject({ id: z.string() }), output: z.strictObject({ content: z.string() }) }] } },
    "export function activate(){return {handlers:{ask:()=>({content:'ok'})}}}",
    "export function register(){return {pages:{home:()=>null}}}");
  const v2 = pack({ name: "历史", key: "history-test", version: "2.0.0", host: "^2", contributes: {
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
