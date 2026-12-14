import { afterAll, expect, test } from "bun:test";
import { createAgentsModule } from "@mothership/agents";
import { createDshIntegration } from "@mothership/dsh-integration";
import { createKnowledgeModule } from "@mothership/knowledge";
import { createSystemPublications } from "@mothership/publications";
import type { AgentDraft, AgentDefinition } from "@mothership/agents/contracts";
import type { SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());
const definition = { description: "Knowledge helper", instructions: "Search only the selected company library." };
type AgentEntry = SystemResourceEntry<AgentDraft, AgentDefinition>;

async function setup() {
  const { db } = database!;
  const fixture = await enterpriseFixture(db);
  const { actor, identity, scope, request, cookie } = fixture;
  const deps = { db, identity };
  const knowledge = createSystemPublications<{ instanceId: string; knowledgeBaseId: string }>({ ...deps, kind: "knowledge" });
  const skills = createSystemPublications<object>({ ...deps, kind: "skill" });
  const mcp = createSystemPublications<object>({ ...deps, kind: "mcp" });
  const agents = createAgentsModule({ ...deps, skills, mcp, knowledge });
  const workspace = { ...scope, workspaceId: crypto.randomUUID(), workspaceSource: "cloud" as const };
  const access = async (req: Request) => req.headers.get("Authorization") === "Bearer knowledge-fixture" ? workspace : null;
  const app = createApp(identity.plugin, agents.plugin, createDshIntegration({ access, models: { current: async () => [] }, skills, mcp, agents, knowledge }));
  const call = (path: string, method = "GET", body?: object) => request(app, path, { method, body, cookie });
  const save = async (input: object) => {
    const response = await call("/api/agents", "POST", { key: crypto.randomUUID(), name: "Knowledge helper", definition: input });
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json()).data as AgentEntry;
  };
  const library = async () => {
    const row = await knowledge.create(actor, { key: crypto.randomUUID(), name: "Binding", definition: { instanceId: "local", knowledgeBaseId: crypto.randomUUID() } });
    const version = await knowledge.publishDraft(actor, row.id, row.revision);
    return { entry: (await knowledge.get(actor, row.id))!, version };
  };
  const fresh = (id: string) => call("/api/agents/" + id).then(r => r.json().then(body => body.data)) as Promise<AgentEntry>;
  return { ...fixture, app, agents, knowledge, library, save, call, fresh };
}

test.skipIf(!database)("Agent knowledge selection pins only the binding and requires explicit library grants", async () => {
  const f = await setup(), library = await f.library();
  const entry = await f.save({ ...definition, knowledge: [library.entry.id] });
  const published = await f.call(`/api/agents/${entry.id}/publish`, "POST", { revision: entry.revision });
  expect(published.status).toBe(200);
  const version = (await published.json()).data as SystemVersion<AgentDefinition>;
  expect(version.definition).toMatchObject({ knowledge: [library.version.id] });
  expect(library.version.definition).toEqual(expect.objectContaining({ instanceId: "local" }));
  const current = await f.fresh(entry.id);
  const userId = (await f.identity.activeMember(f.scope.organizationId, f.scope.memberId))!.userId;
  const grants = { revision: current.revision, organizationIds: [], userIds: [userId] };
  expect((await (await f.call("/api/agents/" + entry.id + "/grant-check", "POST", grants)).json()).data.dependencyWarnings).toHaveLength(1);
  expect((await f.call("/api/agents/" + entry.id + "/organizations", "PATCH", grants)).status).toBe(200);
  expect(await f.agents.canUseKnowledge(f.scope, version.id, library.version.id)).toBe(false);
  expect((await f.knowledge.get(f.actor, library.entry.id))?.organizationIds).toEqual([]);
  await f.knowledge.setOrganizations(f.actor, library.entry.id, [f.scope.organizationId], library.entry.revision);
  const impacts = await f.agents.dependencyImpact(f.actor, "knowledge", [library.version.id], { organizationIds: [] });
  expect(impacts).toMatchObject([{ agentId: entry.id, userIds: [userId] }]);
  expect(await f.agents.canUseKnowledge(f.scope, version.id, library.version.id)).toBe(true);
  const other = await f.library();
  expect(await f.agents.canUseKnowledge(f.scope, version.id, other.version.id)).toBe(false);
  await f.knowledge.setOrganizations(f.actor, library.entry.id, [], (await f.knowledge.get(f.actor, library.entry.id))!.revision);
  expect(await f.agents.canUseKnowledge(f.scope, version.id, library.version.id)).toBe(false);
});

test.skipIf(!database)("manifest keeps direct and Agent knowledge tools scoped and excludes upstream binding details", async () => {
  const f = await setup(), selected = await f.library(), direct = await f.library();
  for (const item of [selected, direct]) await f.knowledge.setOrganizations(f.actor, item.entry.id, [f.scope.organizationId], item.entry.revision);
  const agent = await f.save({ ...definition, knowledge: [selected.entry.id] });
  const pub = (await (await f.call(`/api/agents/${agent.id}/publish`, "POST", { revision: agent.revision })).json()).data as SystemVersion<AgentDefinition>;
  await f.call(`/api/agents/${agent.id}/organizations`, "PATCH", { revision: (await f.fresh(agent.id)).revision, organizationIds: [f.scope.organizationId] });
  const response = await f.request(f.app, "/api/v1/runtime/manifest", { bearer: "knowledge-fixture" });
  const snapshot = (await response.json()).data as { mcp: { id: string; kind?: string }[]; agents: { id: string; definition: AgentDefinition; mcp: { id: string; kind?: string }[] }[] };
  expect(snapshot.mcp).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: selected.version.id, kind: "knowledge", toolsRevision: 2 }),
    expect.objectContaining({ id: direct.version.id, kind: "knowledge", toolsRevision: 2 }),
  ]));
  const row = snapshot.agents.find(({ id }) => id === pub.id)!;
  expect(row.definition.knowledge).toEqual([selected.version.id]);
  expect(row.mcp).toEqual([expect.objectContaining({ id: selected.version.id, kind: "knowledge", toolsRevision: 2 })]);
  expect(JSON.stringify(snapshot)).not.toContain(selected.version.definition.knowledgeBaseId);
  const refs = await f.agents.dependencyReferences(f.actor, [selected.version.id]);
  expect(refs).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: agent.id, dependencyVersionIds: [selected.version.id] })]));
  expect(await f.agents.dependencyImpact(f.actor, "knowledge", [selected.version.id], { organizationIds: [] })).toEqual(expect.arrayContaining([
    expect.objectContaining({ agentId: agent.id, reason: "organization", organizationIds: [f.scope.organizationId] }),
  ]));
});

test.skipIf(!database)("knowledge call authorization uses local policy and rechecks the Agent after dependency reads", async () => {
  const f = await setup(), library = await f.library();
  await f.knowledge.setOrganizations(f.actor, library.entry.id, [f.scope.organizationId], library.entry.revision);
  const agent = await f.save({ ...definition, knowledge: [library.entry.id] });
  const version = (await (await f.call(`/api/agents/${agent.id}/publish`, "POST", { revision: agent.revision })).json()).data as SystemVersion<AgentDefinition>;
  await f.call(`/api/agents/${agent.id}/organizations`, "PATCH", { revision: (await f.fresh(agent.id)).revision, organizationIds: [f.scope.organizationId] });
  let upstreamReads = 0, revokeDuringRead = false;
  const store = createSystemPublications<AgentDraft, AgentDefinition>({ db: database!.db, identity: f.identity, kind: "agent" });
  const local = createAgentsModule({ db: database!.db, identity: f.identity, skills: f.knowledge, mcp: f.knowledge,
    knowledge: { ...f.knowledge,
      visible: async (scope, id) => { upstreamReads++; return f.knowledge.visible(scope, id); },
      policyVisible: async (scope, id) => {
        const result = await f.knowledge.visible(scope, id);
        if (revokeDuringRead) {
          const current = (await store.get(f.actor, agent.id))!;
          await store.setEnabled(f.actor, agent.id, false, current.revision);
        }
        return result;
      },
    } });
  expect(await local.canUseKnowledge(f.scope, version.id, library.version.id)).toBe(true);
  expect(upstreamReads).toBe(0);
  revokeDuringRead = true;
  expect(await local.canUseKnowledge(f.scope, version.id, library.version.id)).toBe(false);
});

test.skipIf(!database)("knowledge grant impact preserves Agent references when the engine is unavailable", async () => {
  const f = await setup(), library = await f.library();
  await f.knowledge.setOrganizations(f.actor, library.entry.id, [f.scope.organizationId], library.entry.revision);
  const agent = await f.save({ ...definition, knowledge: [library.entry.id] });
  await f.call(`/api/agents/${agent.id}/publish`, "POST", { revision: agent.revision });
  await f.call(`/api/agents/${agent.id}/organizations`, "PATCH", { revision: (await f.fresh(agent.id)).revision, organizationIds: [f.scope.organizationId] });
  const offline = createKnowledgeModule({ db: database!.db, identity: f.identity, access: async () => null, config: null });
  let healthReads = 0;
  const resources = createAgentsModule({ db: database!.db, identity: f.identity, skills: f.knowledge, mcp: f.knowledge,
    knowledge: { ...offline, publishedVersion: async () => { healthReads++; return null; } } });
  const impact = await resources.dependencyImpact(f.actor, "knowledge", [library.version.id], { organizationIds: [] });
  expect(impact).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: agent.id, reason: "organization", organizationIds: [f.scope.organizationId] })]));
  expect(healthReads).toBe(0);
});
