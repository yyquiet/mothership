import { afterAll, expect, test } from "bun:test";
import { createDshIntegration } from "@mothership/dsh-integration";
import { createAgentsModule } from "@mothership/agents";
import { createMcpModule } from "@mothership/mcp";
import { createModelsModule } from "@mothership/models";
import { createSkillsModule } from "@mothership/skills";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("agent sharing never grants dependencies and retained versions stay pinned", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, cookie, request, scope } = await enterpriseFixture(db);
  const access = async (request: Request) => request.headers.get("Authorization") === "Bearer runtime-fixture" ? scope : null;
  const models = createModelsModule({ db, identity, access, gateway: {
    baseURL: new URL("http://localhost/"), key: "fixture", aliases: new Set(["fixture"]),
  } });
  const skills = createSkillsModule({ db, identity });
  const mcp = createMcpModule({ db, identity, access, endpoints: new Map() });
  const agents = createAgentsModule({ db, identity, models, skills, mcp });
  const app = createApp(identity.plugin, models.plugin, skills.plugin, mcp.plugin, agents.plugin, createDshIntegration({ access, models, skills, mcp, agents }));
  const base = "/api/organizations/" + scope.organizationId;
  async function publish(path: string, key: string, definition: object, audience: string[] | null = null) {
    const response = await request(app, base + path, { cookie, body: { key, name: key, definition, audience } });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ id: string; versions: { id: string }[] }>;
  }
  await request(app, base + "/models/catalog", { cookie, body: { alias: "fixture" } });
  const model = (await publish("/models", "model", { alias: "fixture", contextWindow: 4096 })).versions[0]!.id;
  const skill = await publish("/skills", "guide", { description: "Guide", instructions: "Read this guide." }, []);
  const skillId = skill.versions[0]!.id;
  const definition = { model, skills: [skillId], description: "Test agent", instructions: "Follow the enterprise guide." };
  const agent = await publish("/agents", "helper", definition);
  expect(await agents.roster(scope)).toEqual([]);
  const audience = await request(app, `${base}/skills/${skill.id}/audience`, {
    method: "PATCH", cookie, body: { audience: [scope.memberId] },
  });
  expect(audience.status).toBe(200);
  const update = await request(app, `${base}/skills/${skill.id}/versions`, { cookie, body: {
    name: "Guide", definition: { description: "New guide", instructions: "Use the updated instructions." },
  } });
  expect(update.status).toBe(200);
  const roster = await agents.roster(scope);
  expect(roster[0]?.version.id).toBe(agent.versions[0]!.id);
  expect(roster[0]?.skills[0]?.version.id).toBe(skillId);
  expect((await request(app, "/api/runtime/manifest")).status).toBe(403);
  const manifest = await request(app, "/api/runtime/manifest", { bearer: "runtime-fixture" });
  expect(manifest.headers.get("Cache-Control")).toBe("no-store");
  const config = await manifest.json();
  expect(config.defaultModel).toBe(model);
  expect(config.models[0]).toMatchObject({ id: model, key: "model", contextWindow: 4096 });
  expect(config.models[0]).not.toHaveProperty("definition");
  expect(config.skills.map((item: { id: string }) => item.id)).toContain(skillId);
  expect(config.agents[0].id).toBe(agent.versions[0]!.id);
  await request(app, `${base}/skills/${skill.id}/versions/${skillId}`, { method: "DELETE", cookie });
  expect(await agents.roster(scope)).toEqual([]);
  const memberWithoutAgent = await (await request(app, "/api/runtime/manifest", { bearer: "runtime-fixture" })).json();
  expect(memberWithoutAgent.agents).toEqual([]);
  expect(memberWithoutAgent.defaultModel).toBe(model);
});

test.skipIf(!database)("restoring a pinned model version recovers the original Agent without changing the default", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, cookie, request, signInMember, scope } = await enterpriseFixture(db);
  const access = async (req: Request) => req.headers.get("Authorization") === "Bearer runtime-fixture" ? scope : null;
  const models = createModelsModule({ db, identity, access, gateway: {
    baseURL: new URL("http://localhost/"), key: "fixture", aliases: new Set(["fixture"]),
  } });
  const skills = createSkillsModule({ db, identity });
  const mcp = createMcpModule({ db, identity, access, endpoints: new Map() });
  const agents = createAgentsModule({ db, identity, models, skills, mcp });
  const app = createApp(identity.plugin, models.plugin, skills.plugin, mcp.plugin, agents.plugin, createDshIntegration({ access, models, skills, mcp, agents }));
  const base = "/api/organizations/" + scope.organizationId;
  const write = async (path: string, body: object) => {
    const response = await request(app, base + path, { cookie, body });
    expect(response.status).toBe(200);
    return response.json();
  };
  const manifest = async () => {
    const response = await request(app, "/api/runtime/manifest", { bearer: "runtime-fixture" });
    expect(response.status).toBe(200);
    return response.json();
  };
  await write("/models/catalog", { alias: "fixture" });
  const publish = (segment: string, key: string, definition: object) => write("/" + segment, {
    key, name: key, definition, audience: null,
  });
  const model = await publish("models", "model", { alias: "fixture", contextWindow: 4096 });
  const original = model.versions[0].id;
  const definition = { model: original, description: "Model upgrade", instructions: "Use the approved model." };
  const agent = await publish("agents", "helper", definition);
  const next = await write(`/models/${model.id}/versions`, { name: "Model v2", definition: { alias: "fixture", contextWindow: 8192 } });
  const upgraded = await manifest();
  expect(upgraded.defaultModel).toBe(next.id);
  expect(upgraded.models.map(({ id }: { id: string }) => id)).toEqual([original, next.id].sort());
  expect(upgraded.agents).toMatchObject([{ id: agent.versions[0].id, definition: { model: original } }]);

  const versionPath = `${base}/models/${model.id}/versions/${original}`;
  expect((await request(app, versionPath, { cookie, method: "DELETE" })).status).toBe(200);
  const withdrawn = await manifest();
  expect(withdrawn.defaultModel).toBe(next.id);
  expect(withdrawn.models.map(({ id }: { id: string }) => id)).toEqual([next.id]);
  expect(withdrawn.agents).toEqual([]);

  const restore = { method: "POST", cookie };
  const restored = await request(app, `${versionPath}/restore`, restore);
  expect(restored.status).toBe(200);
  expect(await restored.json()).toEqual(model.versions[0]);
  expect(await manifest()).toEqual(upgraded);
  expect((await request(app, `${versionPath}/restore`, restore)).status).toBe(200);
  const history = await (await request(app, `${base}/models/${model.id}/history`, { cookie })).json() as { operation: string; versionId: string }[];
  expect(history.filter(({ operation }) => operation === "restore")).toMatchObject([{ versionId: original }]);

  expect((await request(app, versionPath, { cookie, method: "DELETE" })).status).toBe(200);
  const restorePath = `${versionPath}/restore`;
  expect((await request(app, restorePath, { method: "POST" })).status).toBe(401);
  expect((await request(app, restorePath, { ...restore, cookie: await signInMember() })).status).toBe(403);
  const otherOrg = await (await request(app, "/api/organizations", { cookie, body: { name: "Other organization" } })).json() as { id: string };
  expect((await request(app, restorePath.replace(scope.organizationId, otherOrg.id), restore)).status).toBe(404);
  const otherModel = await publish("models", "other-model", { alias: "fixture", contextWindow: 4096 });
  expect((await request(app, restorePath.replace(model.id, otherModel.id), restore)).status).toBe(404);
  expect((await manifest()).agents).toEqual([]);

  const rebound = await write(`/agents/${agent.id}/versions`, { name: agent.name, definition: { ...definition, model: next.id } });
  expect((await manifest()).agents).toMatchObject([{ id: rebound.id, definition: { model: next.id } }]);
});
