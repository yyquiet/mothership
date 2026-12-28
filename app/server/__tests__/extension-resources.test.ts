import { afterAll, beforeAll, expect, test } from "bun:test";
import { wrapApiResponse } from "@mothership/api/server";
import { syncAuthorization } from "@mothership/authorization";
import { createAgentsModule } from "@mothership/agents";
import { createDshIntegration, createDshResourceViewer } from "@mothership/dsh-integration";
import { dshExtensionResourcesHeader, dshResourceViewerPath } from "@mothership/dsh-integration/contracts";
import { createExtensionResourcesModule, type ResourceRegistration } from "@mothership/extension-resources";
import { createPluginsModule } from "@mothership/plugins";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { catalogFixture } from "./plugin-catalog-fixture";
import { createSystemPublications } from "@mothership/publications";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url && openDatabase(url);
let database: Awaited<ReturnType<typeof temporaryDatabase>> | undefined;
beforeAll(async () => { if (url && admin) database = await temporaryDatabase(url, admin.client); });
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
  if (admin) await admin.client.end();
});

const headers = { [dshExtensionResourcesHeader]: "1" };
const root = "/api/extension-resources";

async function setup(catalog?: Awaited<ReturnType<typeof catalogFixture>>) {
  if (!database) throw new Error("Test database required");
  const { db } = catalog ?? database;
  const { identity, scope, request, cookie, signInMember, actor: publisher } = catalog ?? await enterpriseFixture(db);
  const member = await signInMember();
  const actor = (await identity.actor(new Headers({ cookie: member })))!;
  const installationId = crypto.randomUUID();
  const report: ResourceRegistration = { key: "report", title: "报表", installationId, generation: "one",
    packageKey: "acme", protocol: 1, tool: "generate", fields: { marker: "标记" }, inputs: { title: "标题" },
    description: "生成报表", run: ({ definition, input }) => definition.marker + " · " + input.title };
  const other = { ...report, key: "summary", title: "摘要" };
  const registered = [report, other];
  const access = async (request: Request) => request.headers.get("Authorization") === "Bearer fixture" ? scope : null;
  const skills = createSystemPublications<object>({ db, identity, kind: "skill" });
  const mcp = createSystemPublications<object>({ db, identity, kind: "mcp" });
  let agents: ReturnType<typeof createAgentsModule>;
  const extensionResources = createExtensionResourcesModule({ db, identity, access,
    registry: async (_, viewer) => registered.filter(row => !viewer || row.pageKey !== "private"),
    dependencyReferences: (...args) => agents.dependencyReferences(...args),
    dependencyImpact: (...args) => agents.dependencyImpact(...args),
    authorizeAgent: (...args) => agents.canUseExtensionResource(...args) });
  agents = createAgentsModule({ db, identity, skills, mcp, extensionResources });
  const choices = new Map<string, { enabled: boolean; revision: number }>();
  const sources = { skills, mcp, extensionResources, agents, preferences: { list: async () => choices } };
  const viewer = createDshResourceViewer({ ...sources, identity, models: { workspaceCatalog: async () => [], personalUsage: async () => { throw new Error(); } },
    skills: { ...skills, previewVersion: async () => { throw new Error(); } } });
  const context = { actor, scope, workbench: { source: "cloud" as const, name: "云端工作台" }, workspaceId: crypto.randomUUID() };
  const view = (path: string, body?: object, legacy = false) => viewer(new Request("https://workspace.test" + dshResourceViewerPath + path, {
    method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(!legacy && headers) },
    body: body ? JSON.stringify(body) : undefined,
  }), context);
  const app = createApp(identity.plugin, agents.plugin, extensionResources.plugin,
    createDshIntegration({ ...sources, models: { current: async () => [] },
      access: async request => await access(request) ? { ...scope, workspaceId: context.workspaceId, workspaceSource: "cloud" } : null }));
  const api = async (path: string, body?: object, method?: string, status?: number) => {
    const response = await request(app, path, { body, method, cookie });
    if (status) expect(response.status, await response.clone().text()).toBe(status);
    else expect(response.ok, await response.clone().text()).toBe(true);
    return (await response.json()).data;
  };
  const manifest = async (legacy = false) =>
    (await (await request(app, "/api/v1/runtime/manifest", { bearer: "fixture", headers: legacy ? {} : headers })).json()).data;
  const rpc = (id: string, agent?: string, args?: object) => request(app, "/api/v1/runtime/extension-resources/" + id, {
    bearer: "fixture", headers: { Accept: "application/json, text/event-stream", "X-Request-Id": "untrusted", ...(agent && { "X-Mothership-Agent-Version": agent }) },
    body: { jsonrpc: "2.0", id: 1, method: args ? "tools/call" : "tools/list", params: args ? { name: "generate", arguments: args } : {} },
  });
  const definition = (marker: string, type = "acme.report") => ({ installationId, type, generation: "one", values: { marker } });
  const create = (type?: string) => api(root, { name: "模板", key: crypto.randomUUID(), definition: definition("private-v1", type) }, "POST", 201);
  const grant = async (path: string, enabled = true) => api(path + "/organizations", {
    organizationIds: [], userIds: enabled ? [actor.userId] : [], revision: (await api(path)).revision,
  }, "PATCH");
  const publish = async (path: string) => api(path + "/publish", { revision: (await api(path)).revision });
  async function agent(ids: string[]) {
    const row = await api("/api/agents", { name: "报表 Agent", key: crypto.randomUUID(),
      definition: { description: "报表", instructions: "生成报表", extensionResources: ids } });
    const path = "/api/agents/" + row.id;
    const version = await publish(path);
    await grant(path);
    return version;
  }
  return { api, grant, create, publish, manifest, view, rpc, choices, agent, agents, registered, report, definition,
    async runWithTrace(id: string, versionId: string) {
      const request = new Request(`https://workspace.test${dshResourceViewerPath}/items/${id}/run?versionId=${versionId}`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json", "X-Request-Id": "untrusted" },
        body: JSON.stringify({ input: { title: "月报" } }),
      });
      return wrapApiResponse(request, await viewer(request, context), "/api/v1/workbench/*");
    },
    publisher, extensionResources, actor,
    asMember: (path: string, body?: object, method?: string) => request(app, path, { cookie: member, body, method }),
    memberRead: () => request(app, "/api/extension-resource-types", { cookie: member }) };
}

test.skipIf(!url)("extension resources pin the exact template per Agent and gate discovery, direct forms and legacy clients", async () => {
  const f = await setup();
  expect((await f.memberRead()).status).toBe(403);
  expect((await f.api("/api/extension-resource-types")).map((row: { type: string }) => row.type)).toEqual(["acme.report", "acme.summary"]);
  const { id } = await f.create();
  const path = root + "/" + id;
  const v1 = await f.publish(path);
  const agent = await f.agent([id]);
  expect(agent.definition.extensionResources).toEqual([v1.id]);
  expect((await f.rpc(v1.id, agent.id)).status).toBe(403);
  await f.grant(path);
  const other = await f.create("acme.summary");
  const otherVersion = await f.publish(root + "/" + other.id);
  await f.grant(root + "/" + other.id);
  const revision = (await f.api(path)).revision;
  const save = (definition: object, status: number) => f.api(path + "/draft", { name: "新模板", definition, revision }, "PUT", status);
  await save(f.definition("wrong", "acme.summary"), 409);
  await save({ ...f.definition("wrong"), generation: "stale" }, 409);
  await save(f.definition("private-v2"), 200);
  const v2 = await f.publish(path);
  const agentPath = "/api/agents/" + agent.resourceId;
  const saveAgent = async (refreshDependencies: boolean) => f.api(agentPath + "/draft", {
    revision: (await f.api(agentPath)).revision, name: "报表 Agent",
    definition: { description: "报表", instructions: "生成报表", extensionResources: [id], refreshDependencies },
  }, "PUT");
  expect((await saveAgent(false)).draft.definition.pins.extensionResources[id]).toBe(v1.id);
  expect((await saveAgent(true)).draft.definition.pins.extensionResources[id]).toBe(v2.id);
  const snapshot = await f.manifest();
  expect(snapshot.mcp).toContainEqual(expect.objectContaining({ id: v2.id, kind: "extensionResource" }));
  expect(snapshot.agents).toContainEqual(expect.objectContaining({ id: agent.id,
    mcp: [expect.objectContaining({ id: v1.id, kind: "extensionResource" })] }));
  expect(JSON.stringify(snapshot)).not.toMatch(/private-v|installationId|marker/);
  expect(JSON.stringify(await f.manifest(true))).not.toContain(agent.id);
  expect(await (await f.view("/catalog", undefined, true)).text()).not.toContain(agent.id);
  const catalog = await (await f.view("/catalog")).json();
  expect(catalog.resources).toContainEqual(expect.objectContaining({ id, versionId: v2.id, kind: "extensionResource" }));
  expect(JSON.stringify(catalog)).not.toContain("private-v");
  const item = "/items/" + id;
  expect(await (await f.view(item + "?versionId=" + v2.id)).json()).toMatchObject({ extensionInputs: { title: "标题" } });
  const run = (versionId: string) => f.view(item + "/run?versionId=" + versionId, { input: { title: "月报" } });
  expect(await (await run(v2.id)).json()).toEqual({ text: "private-v2 · 月报" });
  expect((await run(v1.id)).status).toBe(404);
  expect((await run(otherVersion.id)).status).toBe(404);
  expect((await f.rpc(v1.id)).status).toBe(403);
  expect((await f.rpc(v2.id, agent.id)).status).toBe(403);
  expect((await f.rpc(otherVersion.id, agent.id)).status).toBe(403);
  expect(await (await f.rpc(v1.id, agent.id)).json()).toMatchObject({ result: { tools: [{ name: "generate", annotations: { readOnlyHint: true } }] } });
  expect(await (await f.rpc(v2.id, undefined, { title: "月报" })).json()).toMatchObject({ result: { content: [{ text: "private-v2 · 月报" }] } });
  expect(await (await f.rpc(v1.id, agent.id, { title: "月报" })).json()).toMatchObject({ result: { content: [{ text: "private-v1 · 月报" }] } });
  expect(await (await f.rpc(v1.id, agent.id, { title: 1 })).json()).toHaveProperty("error");
  f.registered[0] = { ...f.report, protocol: 2, tool: "new_tool", inputs: { day: "日期" },
    run: async ({ protocol, definition, input }) => [protocol, definition.marker, input.title].join("/") };
  expect((await (await f.rpc(v1.id, agent.id, { title: "月报" })).json()).result.content[0].text).toBe("1/private-v1/月报");
  expect(await (await run(v2.id)).json()).toEqual({ text: "1/private-v2/月报" });
  f.registered[0] = f.report;
  f.choices.set(id, { enabled: false, revision: 1 });
  const reduced = await f.manifest();
  expect(JSON.stringify(reduced.mcp)).not.toContain(v2.id);
  expect(JSON.stringify(reduced.agents)).toContain(v1.id);
  await f.api(path + "/versions/" + v1.id, { revision: (await f.api(path)).revision }, "DELETE");
  expect((await f.rpc(v1.id, agent.id)).status).toBe(403);
  expect((await run(v2.id)).status).toBe(200);
  expect(JSON.stringify(await f.manifest())).not.toContain(agent.id);
});

test.skipIf(!url)("工作台与 Agent 工具使用发布鉴权账号和服务端追踪编号，不采信客户端请求头", async () => {
  const f = await setup();
  const { id } = await f.create();
  const version = await f.publish(root + "/" + id);
  await f.grant(root + "/" + id);
  const agent = await f.agent([id]);
  const denied: { actorId: string; requestId: string }[] = [];
  f.report.run = ({ actorId, requestId }) => {
    denied.push({ actorId, requestId });
    throw new Error("private details");
  };
  const direct = await f.runWithTrace(id, version.id);
  expect(direct.status).toBe(503);
  const rpc = await f.rpc(version.id, agent.id, { title: "月报" });
  expect(await rpc.json()).toHaveProperty("error");
  const traces = [direct, rpc].map(response => response.headers.get("X-Request-Id"));
  expect((await direct.json()).requestId).toBe(traces[0]);
  expect(traces[0]).not.toBe(traces[1]);
  for (const id of traces) expect(id).toMatch(/^[a-f0-9-]{36}$/);
  expect(denied.map(event => event.actorId)).toEqual([f.actor.userId, f.actor.userId]);
  expect(traces).toEqual(denied.map(event => event.requestId));
});

test.skipIf(!url)("the final DSH plugin snapshot includes indirectly selected extension resources", async () => {
  await using catalog = await catalogFixture();
  const f = await setup(catalog);
  const { id } = await f.create();
  const path = root + "/" + id;
  await f.publish(path);
  await f.grant(path);
  const agent = await f.agent([id]);
  const { db, domains, identity, workspace, actor, entry, store } = catalog;
  const mcp = await domains.mcp.create(actor, { name: "Tool", key: "tool", definition: { fixture: true } });
  const tool = await domains.mcp.publishDraft(actor, mcp.id, mcp.revision);
  await domains.mcp.setOrganizations(actor, mcp.id, [workspace.organizationId], (await domains.mcp.get(actor, mcp.id))!.revision);
  let revoke = false;
  const plugins = createPluginsModule({ db, identity, objectStore: null, compatibility: pluginCompatibility,
    resolveRuntime: async () => workspace, verifyUploadProof: async () => false,
    sources: {
      skill: domains.skill, knowledge: domains.knowledge, agent: { ...f.agents, visible: f.agents.policyVisible },
      mcp: { ...domains.mcp, visible: async (scope, id) => {
        if (revoke) await f.grant(path, false);
        return domains.mcp.visible(scope, id);
      } },
    },
  });
  const definition = { ...catalog.definition, dependencies: [
    { kind: "agent" as const, resourceId: agent.resourceId, versionId: agent.id },
    { kind: "mcp" as const, resourceId: mcp.id, versionId: tool.id },
  ] };
  const draft = await store.saveDraft(actor, entry.id, { name: "Test", definition, revision: await catalog.revision() });
  const plugin = await store.publishDraft(actor, entry.id, draft.revision);
  await catalog.setGrants([workspace.organizationId]);
  const app = createApp(plugins.plugin);
  const read = async () => (await (await catalog.request(app, "/api/v1/runtime/plugins/catalog")).json()).data;
  expect(await read()).toContainEqual(expect.objectContaining({ versionId: plugin.id }));
  revoke = true;
  expect(await read()).toEqual([]);
}, 30000);

test.skipIf(!url)("无文件权限的资源不能通过编辑草稿、重新发布来继承整空间授权", async () => {
  const f = await setup();
  const { id } = await f.create();
  const path = root + "/" + id;
  const version = await f.publish(path);
  await f.grant(path);
  const run = () => f.view("/items/" + id + "/run?versionId=" + version.id, { input: { title: "测试" } });
  expect((await run()).status).toBe(200);
  f.registered[0] = { ...f.report, storage: { space: "docs", readAll: true } };
  expect((await run()).status).toBe(404);
  expect(await f.extensionResources.publishedVersion(version.id)).toBeNull();
  const { revision } = await f.api(path);
  await f.api(path + "/draft", { name: "模板", revision, definition: f.definition("private-v1") }, "PUT", 409);
  expect((await f.api(path)).revision).toBe(revision);
});

test.skipIf(!url)("ownership, protocol changes, disabled registrations, revocations and late results fail closed", async () => {
  const f = await setup();
  const { id } = await f.create();
  const path = root + "/" + id;
  const version = await f.publish(path);
  await f.grant(path);
  const second = await f.create("acme.summary");
  await f.publish(root + "/" + second.id);
  await f.grant(root + "/" + second.id);
  const agent = await f.agent([id, second.id]);
  const detail = "/items/" + id + "?versionId=" + version.id;
  await f.api(path + "/draft", { revision: (await f.api(path)).revision, name: "待发布", definition: f.definition("next") }, "PUT");
  const run = () => f.view("/items/" + id + "/run?versionId=" + version.id, { input: { title: "测试" } });
  expect((await f.rpc(version.id, agent.id)).status).toBe(200);
  await f.grant(root + "/" + second.id, false);
  expect((await f.rpc(version.id, agent.id)).status).toBe(403);
  await f.grant(root + "/" + second.id);
  for (const replacement of [{ ...f.report, installationId: crypto.randomUUID() }, { ...f.report, storage: { space: "other", readAll: true as const } }]) {
    f.registered[0] = replacement;
    expect((await run()).status).toBe(404);
    expect((await f.rpc(version.id, agent.id)).status).toBe(403);
    expect((await f.api(path)).versions[0].definition.available).toBe(false);
  }
  const revision = (await f.api(path)).revision;
  f.registered.shift();
  await f.api(path, undefined, "GET", 404);
  await f.api(path + "/publish", { revision }, "POST", 409);
  expect((await f.view(detail)).status).toBe(404);
  expect((await f.rpc(version.id)).status).toBe(403);
  f.registered.unshift(f.report);
  // 依赖检查期间直接撤销资源，或只撤销 Agent 所需的另一个固定版本，均不能派发。
  let dispatched = false;
  for (const revoke of [path, root + "/" + second.id]) {
    f.report.run = async ({ authorize }) => {
      await f.grant(revoke, false);
      await authorize();
      dispatched = true;
      return "must-not-leak";
    };
    if (revoke === path) expect((await run()).status).toBe(404);
    else expect(await (await f.rpc(version.id, agent.id, { title: "测试" })).json()).toHaveProperty("error");
    expect(dispatched).toBe(false);
    await f.grant(revoke);
  }
  f.report.run = () => { throw new Error("private details"); };
  expect(await (await run()).text()).not.toContain("private details");
  f.report.run = async () => { await f.grant(path, false); return "must-not-leak"; };
  const response = await run();
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("must-not-leak");
  expect((await f.view(detail)).status).toBe(404);
  expect(await (await f.view("/catalog")).text()).not.toContain(version.id);
  await f.grant(path);
  const result = await (await f.rpc(version.id, agent.id, { title: "测试" })).json();
  expect(result).toHaveProperty("error");
  expect(JSON.stringify(result)).not.toContain("must-not-leak");
  expect((await f.rpc(version.id)).status).toBe(403);
});

test.skipIf(!url)("type pages bind reads and all mutations to the authorized installation and observed generation", async () => {
  const f = await setup();
  Object.assign(f.report, { group: null, icon: "FileOutlined", order: 40 });
  const { installationId } = f.report;
  const query = "?type=acme.report&installationId=" + installationId + "&generation=one";
  const entry = await f.api(root + query, { name: "报表", key: crypto.randomUUID(), definition: f.definition("private") }, "POST", 201);
  expect(entry).toMatchObject({ organizationIds: [], draft: { definition: { type: "acme.report" } } });
  expect(entry.draft.definition).not.toHaveProperty("group");
  const type = (await f.api("/api/extension-resource-types"))[0];
  expect(type).toMatchObject({ group: null, icon: "FileOutlined", order: 40 });
  expect(type).not.toHaveProperty("run");
  const path = root + "/" + entry.id;
  const version = await f.publish(path);
  const other = await f.create("acme.summary");
  const wrong = root + "/" + other.id;
  const revision = (await f.api(path + query)).revision;
  expect((await f.api(root + query)).map((row: { id: string }) => row.id)).toEqual([entry.id]);
  expect((await f.api(root + "?type=acme.summary")).map((row: { id: string }) => row.id)).toEqual([other.id]);
  await f.api(root + "?type=acme.report&type=acme.summary", undefined, "GET", 422);
  await f.api(root + "?type=undefined", undefined, "GET", 422);
  await f.api(root + query.replace(installationId, crypto.randomUUID()), undefined, "GET", 404);
  await f.api(root + query, { name: "摘要", key: crypto.randomUUID(), definition: f.definition("wrong", "acme.summary") }, "POST", 422);
  for (const suffix of ["", "/versions", "/history", "/references"]) await f.api(wrong + suffix + query, undefined, "GET", 404);
  await f.api(wrong + "/publish" + query, { revision: other.revision }, "POST", 404);
  await f.api(wrong + "/organizations" + query, { revision: other.revision, organizationIds: null }, "PATCH", 404);
  await f.api(wrong + "/enabled" + query, { revision: other.revision, enabled: false }, "PATCH", 404);
  await f.api(wrong + "/draft" + query, { revision: other.revision }, "DELETE", 404);
  await f.api(wrong + query, { revision: other.revision }, "DELETE", 404);
  await f.api(path + "/versions/" + version.id + "?type=acme.summary", { revision }, "DELETE", 404);
  expect((await f.api(wrong)).revision).toBe(other.revision);
  f.report.generation = "two";
  await f.api(root + query, undefined, "GET", 409);
  await f.api(path + "/enabled" + query, { revision, enabled: false }, "PATCH", 409);
  f.report.pageKey = "private";
  expect((await f.api("/api/extension-resource-types")).map((row: { type: string }) => row.type)).toEqual(["acme.summary"]);
  expect(JSON.stringify(await f.api(root))).not.toContain(entry.id);
  for (const suffix of ["", "/versions", "/history", "/references"]) await f.api(path + suffix, undefined, "GET", 404);
  await f.api(path + "/enabled", { revision, enabled: false }, "PATCH", 409);
  await f.api(path + "/organizations", { revision, organizationIds: null }, "PATCH", 409);
  await f.api(path + "/versions/" + version.id, { revision }, "DELETE", 409);
  await f.api(path + "/enabled?type=acme.report", { revision, enabled: false }, "PATCH", 404);
  f.report.pageKey = undefined;
  expect((await f.api(path)).revision).toBe(revision);
});

test.skipIf(!url)("标签调整不阻止发布，草稿和复制版本遇到结构变更要求重新编辑", async () => {
  const f = await setup();
  const path = root + "/" + (await f.create()).id;
  f.registered[0] = { ...f.report, fields: { marker: "新标签" }, inputs: { title: "新标题" } };
  const version = await f.publish(path);
  const revision = async () => (await f.api(path)).revision;
  const copy = path + "/versions/" + version.id + "/copy-draft";
  await f.api(copy, { revision: await revision() });
  f.registered[0] = { ...f.report, fields: { next: "新版" } };
  await f.api(copy, { revision: await revision() }, "POST", 409);
  await f.api(path + "/publish", { revision: await revision() }, "POST", 409);
  expect((await f.api(path)).draft.definition.values).toEqual({ marker: "private-v1" });
  await f.api(path + "/draft", { revision: await revision(), name: "新版", definition: f.definition("old") }, "PUT", 422);
  await f.api(path + "/draft", { revision: await revision(), name: "新版",
    definition: { ...f.definition(""), values: { next: "new" } } }, "PUT");
  await f.publish(path);
});

test.skipIf(!url)("installation impact and exact Agent pins survive deactivation without reading template contents", async () => {
  const f = await setup();
  const { id } = await f.create();
  const path = root + "/" + id;
  const version = await f.publish(path);
  expect((await f.api(path)).organizationIds).toEqual([]);
  const agent = await f.agent([id]);
  await f.grant(path);
  const { revision } = await f.api(path);
  const refs = await f.api(path + "/references?type=acme.report");
  expect(refs).toMatchObject([{ agentVersionId: agent.id, dependencyVersionIds: [version.id] }]);
  expect(await f.api(path + "/impact?type=acme.report", { revision, userIds: [], organizationIds: [] }))
    .toMatchObject([{ agentVersionId: agent.id, dependencyVersionIds: [version.id], reason: "organization" }]);
  await f.api(path + "/impact?type=acme.report", { revision: revision - 1 }, "POST", 409);
  await f.api(path + "/impact?type=acme.report", { revision, withdrawnVersionId: crypto.randomUUID() }, "POST", 404);
  await f.api(path + "/versions/" + version.id, { revision }, "DELETE");
  f.report.protocol = 2;
  await f.api(path + "/draft", { name: "新版", revision: (await f.api(path)).revision, definition: f.definition("secret") }, "PUT");
  f.registered.length = 0;
  const { installationId } = f.report;
  const impact = await f.extensionResources.impact(f.publisher, installationId);
  expect(impact).toMatchObject({ resources: 1, versions: 1, grants: 1, references: 1, referenceLabels: ["报表 Agent · v1"] });
  expect(JSON.stringify(impact)).not.toMatch(/private|secret/);
  expect(await f.extensionResources.impact(f.actor, installationId)).toMatchObject({ resources: null, references: null });
  expect(await f.extensionResources.impact({ ...f.publisher, permissions: { "extensionResource.read": "all" } }, installationId))
    .toMatchObject({ resources: 1, references: null });
  const protocols = await f.extensionResources.protocols(installationId);
  expect(protocols).toEqual([{ key: "report" }]);
  expect(JSON.stringify(protocols)).not.toMatch(/private|secret/);
  expect(await f.extensionResources.protocols(crypto.randomUUID())).toEqual([]);
});

test.skipIf(!url)("grant-only operators may look up recipients and adjust policy without seeing template contents", async () => {
  await using catalog = await catalogFixture();
  const f = await setup(catalog);
  const { id, revision } = await f.create();
  const path = root + "/" + id;
  const query = "?type=acme.report";
  const roles = [
    { key: "platform_admin", name: "系统管理员", scope: "platform", permissions: [{ key: "*", scope: "all" }] },
    ...["member", "admin"].map(key => ({ key, name: key, scope: "organization", permissions: [{ key: "workspace.read", scope: "organization" }] })),
    { key: "grant", name: "资源授权", scope: "platform", permissions: [{ key: "extensionResource.grant", scope: "all" }] },
  ];
  await syncAuthorization(catalog.db, { roles });
  const lookup = () => f.asMember("/api/grant-subjects");
  expect((await lookup()).status).toBe(403);
  const assign = (role: string | null) => f.api("/api/users/" + f.actor.userId, { role }, "PATCH");
  await assign("grant");
  const subjects = (await (await lookup()).json()).data;
  expect(Object.keys(subjects.users[0]).sort()).toEqual(["active", "email", "id", "name"]);
  for (const target of ["/api/users", "/api/extension-resource-types", root + query, path + query, path + "/references" + query])
    expect((await f.asMember(target)).status).toBe(403);
  const grant = (revision: number) => f.asMember(path + "/organizations" + query, {
    revision, organizationIds: [], userIds: [f.actor.userId],
  }, "PATCH");
  const response = await grant(revision);
  expect((await response.json()).data).toEqual({ id, revision: revision + 1 });
  expect((await f.api(path)).currentVersionId).toBeNull();
  expect((await f.asMember(path + "/publish" + query, { revision: revision + 1 })).status).toBe(403);
  await assign(null);
  expect((await lookup()).status).toBe(403);
  expect((await grant(revision + 1)).status).toBe(403);
});
