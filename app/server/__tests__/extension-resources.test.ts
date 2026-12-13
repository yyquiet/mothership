import { afterAll, expect, test } from "bun:test";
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
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url && openDatabase(url);
afterAll(() => database ? database.client.end() : undefined);

const headers = { [dshExtensionResourcesHeader]: "1" };
const root = "/api/extension-resources";

async function setup(catalog?: Awaited<ReturnType<typeof catalogFixture>>) {
  if (!database) throw new Error("Test database required");
  const { db } = catalog ?? database;
  const { identity, scope, request, cookie, signInMember } = catalog ?? await enterpriseFixture(db);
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
  const extensionResources = createExtensionResourcesModule({ db, identity, access, registry: async () => registered,
    authorizeAgent: (...args) => agents.canUseExtensionResource(...args) });
  agents = createAgentsModule({ db, identity, skills, mcp, extensionResources });
  const choices = new Map<string, { enabled: boolean; revision: number }>();
  const sources = { skills, mcp, extensionResources, agents, preferences: { list: async () => choices } };
  const viewer = createDshResourceViewer({ ...sources, identity, models: { workspaceCatalog: async () => [], personalUsage: async () => { throw new Error(); } },
    skills: { ...skills, previewVersion: async () => { throw new Error(); } } });
  const context = { actor, scope, workspaceId: crypto.randomUUID() };
  const view = (path: string, body?: object, legacy = false) => viewer(new Request("https://workspace.test" + dshResourceViewerPath + path, {
    method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(!legacy && headers) },
    body: body ? JSON.stringify(body) : undefined,
  }), context);
  const app = createApp(identity.plugin, agents.plugin, extensionResources.plugin,
    createDshIntegration({ ...sources, access, models: { current: async () => [] } }));
  const api = async (path: string, body?: object, method?: string, status?: number) => {
    const response = await request(app, path, { body, method, cookie });
    if (status) expect(response.status, await response.clone().text()).toBe(status);
    else expect(response.ok, await response.clone().text()).toBe(true);
    return (await response.json()).data;
  };
  const manifest = async (legacy = false) =>
    (await (await request(app, "/api/v1/runtime/manifest", { bearer: "fixture", headers: legacy ? {} : headers })).json()).data;
  const rpc = (id: string, agent?: string, args?: object) => request(app, "/api/v1/runtime/extension-resources/" + id, {
    bearer: "fixture", headers: { Accept: "application/json, text/event-stream", ...(agent && { "X-Mothership-Agent-Version": agent }) },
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
    memberRead: () => request(app, "/api/extension-resource-types", { cookie: member }) };
}

test.skipIf(!database)("extension resources pin the exact template per Agent and gate discovery, direct forms and legacy clients", async () => {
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
  f.choices.set(id, { enabled: false, revision: 1 });
  const reduced = await f.manifest();
  expect(JSON.stringify(reduced.mcp)).not.toContain(v2.id);
  expect(JSON.stringify(reduced.agents)).toContain(v1.id);
  await f.api(path + "/versions/" + v1.id, { revision: (await f.api(path)).revision }, "DELETE");
  expect((await f.rpc(v1.id, agent.id)).status).toBe(403);
  expect((await run(v2.id)).status).toBe(200);
  expect(JSON.stringify(await f.manifest())).not.toContain(agent.id);
});

test.skipIf(!database)("the final DSH plugin snapshot includes indirectly selected extension resources", async () => {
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

test.skipIf(!database)("ownership, protocol changes, disabled registrations, revocations and late results fail closed", async () => {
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
  for (const replacement of [{ ...f.report, installationId: crypto.randomUUID() }, { ...f.report, protocol: 2 },
    { ...f.report, inputs: { replaced: "替换" } }]) {
    f.registered[0] = replacement;
    expect((await run()).status).toBe(404);
    expect((await f.rpc(version.id, agent.id)).status).toBe(403);
    expect((await f.api(path)).versions[0].definition.available).toBe(false);
  }
  f.registered.shift();
  await f.api(path + "/publish", { revision: (await f.api(path)).revision }, "POST", 409);
  expect((await f.view(detail)).status).toBe(404);
  expect((await f.rpc(version.id)).status).toBe(403);
  f.registered.unshift(f.report);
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
