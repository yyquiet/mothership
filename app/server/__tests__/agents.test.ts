import { afterAll, expect, test } from "bun:test";
import { createAgentsModule } from "@mothership/agents";
import type { AgentDraft } from "@mothership/agents/contracts";
import { createDshIntegration } from "@mothership/dsh-integration";
import { createSystemPublications } from "@mothership/publications";
import type { SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

type Fields = { description: string; instructions: string; skills?: string[]; mcp?: string[] };
type AgentEntry = SystemResourceEntry<AgentDraft, Fields>;
const fields: Fields = { description: "Try the helper", instructions: "Use the configured resources." };

async function setup() {
  const { db } = database!;
  const { identity, actor, cookie, request, signInMember, scope } = await enterpriseFixture(db);
  const deps = { db, identity };
  const skills = createSystemPublications<{ name: string; description: string }>({ ...deps, kind: "skill" });
  const mcp = createSystemPublications<{ description: string }>({ ...deps, kind: "mcp" });
  const agents = createAgentsModule({ ...deps, skills, mcp });
  const workspace = { ...scope, workspaceId: crypto.randomUUID(), workspaceSource: "cloud" as const };
  const access = async (req: Request) => req.headers.get("Authorization") === "Bearer runtime-fixture" ? workspace : null;
  const app = createApp(identity.plugin, agents.plugin, createDshIntegration({ access, models: { current: async () => [] }, skills, mcp, agents }));
  const call = (path: string, method = "GET", body?: object, auth = cookie) =>
    request(app, "/api/agents" + path, { method, body, cookie: auth });
  const write = async <T>(path: string, method: string, body: object) => {
    const response = await call(path, method, body);
    expect(response.status, await response.clone().text()).toBe(path === "" ? 201 : 200);
    return (await response.json()).data as T;
  };
  const create = (definition: Fields & { refreshDependencies?: boolean }) =>
    write<AgentEntry>("", "POST", { key: crypto.randomUUID(), name: "Helper", definition });
  const fresh = (id: string) => (call("/" + id).then((res) => res.json().then(body => body.data)) as Promise<AgentEntry>);
  const save = (entry: AgentEntry, definition: Fields & { refreshDependencies?: boolean }) =>
    write<AgentEntry>(`/${entry.id}/draft`, "PUT", { name: entry.name, definition, revision: entry.revision });
  const publish = (entry: AgentEntry, notes?: string) =>
    write<SystemVersion<Fields>>(`/${entry.id}/publish`, "POST", { revision: entry.revision, notes });
  const grant = (entry: AgentEntry, organizationIds: string[] | null) =>
    call(`/${entry.id}/organizations`, "PATCH", { organizationIds, revision: entry.revision });
  const skill = async (name = "guide") => {
    const entry = await skills.create(actor, { key: crypto.randomUUID(), name: "Guide", definition: { name, description: "How to get started" } });
    const version = await skills.publishDraft(actor, entry.id, entry.revision);
    return { entry: (await skills.get(actor, entry.id))!, version };
  };
  const remote = async () => {
    const entry = await mcp.create(actor, { key: crypto.randomUUID(), name: "Tool", definition: { description: "Look up data" } });
    const version = await mcp.publishDraft(actor, entry.id, entry.revision);
    return { entry: (await mcp.get(actor, entry.id))!, version };
  };
  const manifest = () => request(app, "/api/v1/runtime/manifest", { bearer: "runtime-fixture" }).then((res) => res.json().then(body => body.data));
  return { actor, agents, skills, mcp, skill, remote, manifest, call, create, fresh, save, publish, grant, scope, signInMember };
}

test.skipIf(!database)("only platform administrators maintain Agents; a resource-free Agent is initially private", async () => {
  const { agents, call, create, fresh, publish, grant, scope, signInMember } = await setup();
  expect((await call("", "GET", undefined, "")).status).toBe(401);
  expect((await call("", "GET", undefined, await signInMember())).status).toBe(403);
  const entry = await create(fields);
  expect(entry.organizationIds).toEqual([]);
  const version = await publish(entry);
  expect(version.definition).toEqual({ ...fields, skills: [], mcp: [] });
  const ownPublications = async () => (await agents.roster(scope)).filter(({ resource }) => resource.id === entry.id).map(({ version }) => version.id);
  expect(await ownPublications()).toEqual([]);
  const latest = await fresh(entry.id);
  expect((await grant(latest, [scope.organizationId])).status).toBe(200);
  expect(await ownPublications()).toEqual([version.id]);
});

test.skipIf(!database)("editing instructions leaves pins in place and only an explicit refresh picks newer versions", async () => {
  const { actor, skills, skill, create, fresh, save, publish, call } = await setup();
  const guide = await skill();
  const initial = await create({ ...fields, skills: [guide.entry.id] });
  expect((await publish(initial)).definition.skills).toEqual([guide.version.id]);

  const update = await skills.saveDraft(actor, guide.entry.id, {
    revision: guide.entry.revision, name: guide.entry.name, definition: { name: "guide", description: "New revision" },
  });
  const next = await skills.publishDraft(actor, guide.entry.id, update.revision);

  const edited = await save(await fresh(initial.id), { ...fields, instructions: "Continue using the fixed guide.", skills: [guide.entry.id] });
  const check = await call(`/${initial.id}/publish-check`);
  expect(check.status).toBe(200);
  expect((await check.json()).data).toEqual({ issues: [] });
  expect((await publish(edited)).definition.skills).toEqual([guide.version.id]);

  const refreshed = await save(await fresh(initial.id), { ...fields, skills: [guide.entry.id], refreshDependencies: true });
  expect((await publish(refreshed)).definition.skills).toEqual([next.id]);
});

test.skipIf(!database)("grant and publish previews warn about audience gaps, while exact runtime pins remain enforced", async () => {
  const { actor, agents, skills, skill, remote, mcp, create, fresh, save, publish, grant, call, scope } = await setup();
  const guide = await skill();
  const service = await remote();
  const initial = await create({ ...fields, skills: [guide.entry.id], mcp: [service.entry.id] });
  const old = await publish(initial);
  let entry = await fresh(initial.id);
  const preview = await call("/" + entry.id + "/grant-check", "POST", { revision: entry.revision, organizationIds: [scope.organizationId] });
  expect((await preview.json()).data.dependencyWarnings).toHaveLength(2);
  expect((await grant(entry, [scope.organizationId])).status).toBe(200);
  expect(await agents.canUseMcp(scope, old.id, service.version.id)).toBe(false);
  expect((await skills.get(actor, guide.entry.id))?.organizationIds).toEqual([]);
  expect((await mcp.get(actor, service.entry.id))?.organizationIds).toEqual([]);
  await skills.setOrganizations(actor, guide.entry.id, [scope.organizationId], guide.entry.revision);
  await mcp.setOrganizations(actor, service.entry.id, null, service.entry.revision);
  expect((await grant(await fresh(entry.id), null)).status).toBe(200);
  expect((await grant(await fresh(entry.id), [scope.organizationId])).status).toBe(200);
  expect(await agents.canUseMcp(scope, old.id, service.version.id)).toBe(true);

  const unrelated = await remote();
  const newer = await save(await fresh(entry.id), { ...fields, mcp: [unrelated.entry.id] });
  const check = (await (await call("/" + entry.id + "/publish-check")).json()).data;
  expect(check.issues).toEqual([]);
  expect(check.dependencyWarnings).toHaveLength(1);
  const next = await publish(newer);
  expect(await agents.canUseMcp(scope, next.id, unrelated.version.id)).toBe(false);
  await mcp.setOrganizations(actor, unrelated.entry.id, null, unrelated.entry.revision);
  expect(await agents.canUseMcp(scope, next.id, service.version.id)).toBe(false);
  expect(await agents.canUseMcp(scope, next.id, unrelated.version.id)).toBe(true);
  const currentGuide = (await skills.get(actor, guide.entry.id))!;
  await skills.setOrganizations(actor, guide.entry.id, [], currentGuide.revision);
  expect(await agents.canUseMcp(scope, old.id, service.version.id)).toBe(false);
  entry = await fresh(entry.id);
  expect((await grant(entry, [scope.organizationId])).status).toBe(200);
  entry = await fresh(entry.id);
  expect((await call(`/${entry.id}/versions/${old.id}`, "DELETE", { revision: entry.revision })).status).toBe(200);
  expect((await grant(await fresh(entry.id), [scope.organizationId])).status).toBe(200);
});

test.skipIf(!database)("Agent publication rejects two Skills with the same original name and a withdrawn pin", async () => {
  const { actor, skills, skill, create, call, fresh, save, publish } = await setup();
  const left = await skill("same");
  const right = await skill("same");
  const entry = await create({ ...fields, skills: [left.entry.id, right.entry.id] });
  const publishResponse = await call(`/${entry.id}/publish`, "POST", { revision: entry.revision });
  expect(publishResponse.status).toBe(422);
  expect((await publishResponse.json()).error.message).toContain("same");

  const single = await save(entry, { ...fields, skills: [left.entry.id] });
  await publish(single);
  await skills.withdraw(actor, left.entry.id, left.version.id, left.entry.revision);
  const edited = await save(await fresh(entry.id), { ...fields, skills: [left.entry.id] });
  expect((await call(`/${entry.id}/publish`, "POST", { revision: edited.revision })).status).toBe(422);
});

test.skipIf(!database)("the runtime manifest includes historical Agent dependencies separately from the direct Skill catalog", async () => {
  const { actor, skills, skill, remote, mcp, create, fresh, publish, grant, scope, manifest } = await setup();
  const guide = await skill();
  const tool = await remote();
  const skillGranted = await skills.setOrganizations(actor, guide.entry.id, [scope.organizationId], guide.entry.revision);
  await mcp.setOrganizations(actor, tool.entry.id, [scope.organizationId], tool.entry.revision);
  const agent = await create({ ...fields, skills: [guide.entry.id], mcp: [tool.entry.id] });
  const version = await publish(agent);
  expect((await grant(await fresh(agent.id), [scope.organizationId])).status).toBe(200);
  const skillDraft = await skills.saveDraft(actor, guide.entry.id, {
    revision: skillGranted.revision, name: skillGranted.name, definition: { name: "guide", description: "Changed bytes" },
  });
  const newest = await skills.publishDraft(actor, guide.entry.id, skillDraft.revision);
  const roster = await manifest() as { models: unknown[]; directSkillIds: string[]; skills: { id: string }[]; agents: unknown[] };
  expect(roster.models).toEqual([]);
  const guideVersions = new Set([guide.version.id, newest.id]);
  expect(roster.directSkillIds.filter((id) => guideVersions.has(id))).toEqual([newest.id]);
  expect(roster.skills.map(({ id }) => id).filter((id) => guideVersions.has(id)).sort()).toEqual([guide.version.id, newest.id].sort());
  expect(roster.agents).toContainEqual(expect.objectContaining({ id: version.id, current: true, mcp: [expect.objectContaining({ id: tool.version.id })],
    definition: { ...fields, skills: [guide.version.id], mcp: [tool.version.id] } }));
});

test.skipIf(!database)("dependency impact distinguishes removed organization access from an expanded grant", async () => {
  const { actor, agents, skills, skill, create, fresh, save, publish, grant, scope } = await setup();
  const guide = await skill();
  await skills.setOrganizations(actor, guide.entry.id, [scope.organizationId], guide.entry.revision);
  const initial = await create({ ...fields, skills: [guide.entry.id] });
  const version = await publish(initial);
  expect((await grant(await fresh(initial.id), [scope.organizationId])).status).toBe(200);
  await save(await fresh(initial.id), { ...fields, skills: [guide.entry.id] });
  const ids = [guide.version.id];
  expect(await agents.dependencyImpact(actor, "skill", ids, { organizationIds: null })).toEqual([]);
  expect(await agents.dependencyImpact(actor, "skill", ids, { organizationIds: [] })).toEqual([
    { agentId: initial.id, agentName: "Helper", agentVersionId: version.id, agentVersionNumber: 1,
      dependencyVersionIds: ids, organizationIds: [scope.organizationId], reason: "organization" },
    { agentId: initial.id, agentName: "Helper", agentVersionId: null, agentVersionNumber: null,
      dependencyVersionIds: ids, organizationIds: [scope.organizationId], reason: "organization" },
  ]);
  expect(await agents.dependencyImpact(actor, "skill", ids, { withdrawnVersionId: crypto.randomUUID() })).toEqual([]);
  const currentGuide = (await skills.get(actor, guide.entry.id))!;
  await skills.setOrganizations(actor, guide.entry.id, [], currentGuide.revision);
  expect(await agents.dependencyImpact(actor, "skill", ids, { organizationIds: [] })).toEqual([]);
});

test.skipIf(!database)("narrowing a dependency from all organizations identifies lost access on each Agent version and draft", async () => {
  const { actor, agents, skills, skill, create, fresh, save, publish, grant, scope } = await setup();
  const retained = (await enterpriseFixture(database!.db)).scope.organizationId;
  const lost = scope.organizationId;
  const guide = await skill();
  await skills.setOrganizations(actor, guide.entry.id, null, guide.entry.revision);
  const definition = { ...fields, skills: [guide.entry.id] };
  async function referencingAgent(organizations: string[] | null) {
    const agent = await create(definition);
    const version = await publish(agent);
    expect((await grant(await fresh(agent.id), organizations)).status).toBe(200);
    await save(await fresh(agent.id), definition);
    return { id: agent.id, versionId: version.id };
  }
  try {
    const all = await referencingAgent(null);
    const specific = await referencingAgent([lost]);
    const unaffected = await referencingAgent([retained]);
    const ids = [guide.version.id];
    for (const organizationIds of [[retained], []]) {
      const impacts = await agents.dependencyImpact(actor, "skill", ids, { organizationIds });
      const partial = impacts.filter(({ agentId }) => agentId === specific.id);
      expect(partial).toHaveLength(2);
      expect(partial.map(({ agentVersionId }) => agentVersionId)).toEqual([specific.versionId, null]);
      expect(partial.every((ref) => ref.organizationIds?.length === 1 && ref.organizationIds[0] === lost)).toBe(true);
      const universal = impacts.filter(({ agentId }) => agentId === all.id);
      expect(universal).toHaveLength(2);
      expect(universal.map(({ agentVersionId }) => agentVersionId)).toEqual([all.versionId, null]);
      for (const ref of universal) {
        expect(ref.organizationIds).toContain(lost);
        expect(ref.organizationIds?.includes(retained)).toBe(organizationIds.length === 0);
        expect(ref).toMatchObject({ futureOrganizations: true });
      }
      expect(impacts.filter(({ agentId }) => agentId === unaffected.id)).toHaveLength(organizationIds.length ? 0 : 2);
    }
  } finally {
    const currentGuide = (await skills.get(actor, guide.entry.id))!;
    await skills.setOrganizations(actor, guide.entry.id, [], currentGuide.revision);
  }
});

test.skipIf(!database)("refresh updates usable successors while retaining pins without a usable successor", async () => {
  const { actor, skills, skill, create, fresh, save, publish } = await setup();
  const guide = await skill("guide");
  const reference = await skill("reference");
  const definition = { ...fields, skills: [guide.entry.id, reference.entry.id] };
  const agent = await create(definition);
  await publish(agent);

  const next = await skills.saveDraft(actor, guide.entry.id, {
    revision: guide.entry.revision, name: guide.entry.name, definition: { name: "guide", description: "New guide" },
  });
  const available = await skills.publishDraft(actor, guide.entry.id, next.revision);
  const obsolete = await skills.saveDraft(actor, reference.entry.id, {
    revision: reference.entry.revision, name: reference.entry.name, definition: { name: "reference", description: "Broken update" },
  });
  const withdrawn = await skills.publishDraft(actor, reference.entry.id, obsolete.revision);
  const latest = (await skills.get(actor, reference.entry.id))!;
  await skills.withdraw(actor, reference.entry.id, withdrawn.id, latest.revision);

  const refreshed = await save(await fresh(agent.id), { ...definition, refreshDependencies: true });
  expect(refreshed.draft?.definition.pins?.skills).toEqual({
    [guide.entry.id]: available.id, [reference.entry.id]: reference.version.id,
  });
  expect((await publish(refreshed)).definition.skills).toEqual([available.id, reference.version.id]);
});

test.skipIf(!database)("an ungranted Agent still checks fixed dependency availability when restoring or enabling", async () => {
  const { actor, skills, skill, create, fresh, publish, call } = await setup();
  const guide = await skill();
  const agent = await create({ ...fields, skills: [guide.entry.id] });
  const version = await publish(agent);
  const enabled = await fresh(agent.id);
  expect((await call(`/${agent.id}/enabled`, "PATCH", { revision: enabled.revision, enabled: false })).status).toBe(200);
  await skills.withdraw(actor, guide.entry.id, guide.version.id, guide.entry.revision);

  const disabled = await fresh(agent.id);
  expect((await call(`/${agent.id}/enabled`, "PATCH", { revision: disabled.revision, enabled: true })).status).toBe(422);
  expect((await call(`/${agent.id}/versions/${version.id}`, "DELETE", { revision: disabled.revision })).status).toBe(200);
  const withdrawn = await fresh(agent.id);
  expect((await call(`/${agent.id}/versions/${version.id}/restore`, "POST", { revision: withdrawn.revision })).status).toBe(422);
});

test.skipIf(!database)("a draft conflict does not block Agent grants and dependency loss never blocks clearing access", async () => {
  const { actor, skill, skills, create, fresh, publish, save, grant, scope } = await setup();
  const guide = await skill();
  const candidate = await skill("reference");
  const shared = await skills.setOrganizations(actor, guide.entry.id, [scope.organizationId], guide.entry.revision);
  const initial = await create({ ...fields, skills: [guide.entry.id] });
  await publish(initial);
  const edited = await save(await fresh(initial.id), { ...fields, skills: [candidate.entry.id] });
  expect(edited.draft?.definition.skills).toEqual([candidate.entry.id]);
  expect((await grant(edited, [scope.organizationId])).status).toBe(200);
  await skills.withdraw(actor, guide.entry.id, guide.version.id, shared.revision);
  expect((await grant(await fresh(edited.id), [])).status).toBe(200);
});

test.skipIf(!database)("an Agent can publish repaired dependencies after an older pin is withdrawn", async () => {
  const { actor, skill, skills, create, fresh, publish, save, grant, scope, call } = await setup();
  const guide = await skill();
  const shared = await skills.setOrganizations(actor, guide.entry.id, [scope.organizationId], guide.entry.revision);
  const definition = { ...fields, skills: [guide.entry.id] };
  const agent = await create(definition);
  const initial = await publish(agent);
  expect((await grant(await fresh(agent.id), [scope.organizationId])).status).toBe(200);

  const update = await skills.saveDraft(actor, guide.entry.id, {
    revision: shared.revision, name: guide.entry.name, definition: { name: "guide", description: "Replacement" },
  });
  const successor = await skills.publishDraft(actor, guide.entry.id, update.revision);
  await skills.withdraw(actor, guide.entry.id, guide.version.id, (await skills.get(actor, guide.entry.id))!.revision);
  const draft = await save(await fresh(agent.id), { ...definition, refreshDependencies: true });
  expect((await (await call(`/${agent.id}/publish-check`)).json()).data).toEqual({ issues: [] });
  const repaired = await publish(draft);
  expect(repaired.definition.skills).toEqual([successor.id]);
  expect((await fresh(agent.id)).versions.find(({ id }) => id === initial.id)?.definition.skills).toEqual([guide.version.id]);
});

test.skipIf(!database)("copying Agent history preserves its fixed pins and can be discarded without changing the current publication", async () => {
  const { actor, skills, skill, create, fresh, save, publish, call } = await setup();
  const guide = await skill();
  const definition = { ...fields, skills: [guide.entry.id] };
  const initial = await create(definition);
  const first = await publish(initial, "Original release");
  const update = await skills.saveDraft(actor, guide.entry.id, {
    revision: guide.entry.revision, name: guide.entry.name, definition: { name: "guide", description: "New revision" },
  });
  const successor = await skills.publishDraft(actor, guide.entry.id, update.revision);
  const refreshed = await save(await fresh(initial.id), { ...definition, refreshDependencies: true });
  const second = await publish(refreshed, "Dependency refresh");
  const entry = await fresh(initial.id);
  const copied = await call(`/${entry.id}/versions/${first.id}/copy-draft`, "POST", { revision: entry.revision });
  expect(copied.status, await copied.clone().text()).toBe(200);
  const result = (await copied.json()).data as AgentEntry;
  expect(result.draft?.definition.pins?.skills).toEqual({ [guide.entry.id]: guide.version.id });
  expect(result.currentVersionId).toBe(second.id);
  expect(result.versions).toMatchObject([
    { id: second.id, notes: "Dependency refresh", definition: { skills: [successor.id] } },
    { id: first.id, notes: "Original release", definition: { skills: [guide.version.id] } },
  ]);
  expect((await call(`/${entry.id}/draft`, "DELETE", { revision: result.revision })).status).toBe(200);
  expect(await fresh(entry.id)).toMatchObject({ draft: null, currentVersionId: second.id, organizationIds: [] });
});

test.skipIf(!database)("the complete dependency reference list includes ungranted drafts and withdrawn publications", async () => {
  const { actor, agents, skill, create, fresh, save, publish, call } = await setup();
  const guide = await skill();
  const definition = { ...fields, skills: [guide.entry.id] };
  const agent = await create(definition);
  const version = await publish(agent);
  const draft = await save(await fresh(agent.id), definition);
  expect((await call(`/${agent.id}/versions/${version.id}`, "DELETE", { revision: draft.revision })).status).toBe(200);
  const ids = [guide.version.id];
  expect(await agents.dependencyReferences(actor, ids)).toEqual([
    { agentId: agent.id, agentName: "Helper", agentVersionId: version.id, agentVersionNumber: 1, organizationIds: [], dependencyVersionIds: ids },
    { agentId: agent.id, agentName: "Helper", agentVersionId: null, agentVersionNumber: null, organizationIds: [], dependencyVersionIds: ids },
  ]);
  expect(await agents.dependencyImpact(actor, "skill", ids, { organizationIds: [] })).toEqual([]);
});

test.skipIf(!database)("an Agent draft rejects a dependency update if the reviewed successor changed", async () => {
  const { actor, skills, skill, create, fresh, publish, call } = await setup();
  const guide = await skill();
  const definition = { ...fields, skills: [guide.entry.id] };
  const initial = await create(definition);
  await publish(initial);
  const update = await skills.saveDraft(actor, guide.entry.id, {
    revision: guide.entry.revision, name: guide.entry.name, definition: { name: "guide", description: "Unexpected update" },
  });
  await skills.publishDraft(actor, guide.entry.id, update.revision);
  const latest = await fresh(initial.id);
  const response = await call(`/${latest.id}/draft`, "PUT", { name: latest.name, revision: latest.revision,
    definition: { ...definition, refreshDependencies: true, pins: { skills: { [guide.entry.id]: guide.version.id }, mcp: {} } },
  });
  expect(response.status).toBe(409);
  expect((await fresh(initial.id)).draft).toBeNull();
});
