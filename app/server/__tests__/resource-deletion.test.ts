import { afterAll, beforeAll, expect, test } from "bun:test";
import { createAgentsModule } from "@mothership/agents";
import type { AgentDraft, AgentDefinition } from "@mothership/agents/contracts";
import type { SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import { toAgentDraft, findUnavailableDependencies } from "../../../packages/agents/web/dependencies";
import { createSystemPublications, systemPublicationRoutes } from "@mothership/publications";
import { readGrants } from "@mothership/authorization/acl";
import { sql } from "drizzle-orm";
import { t } from "elysia";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url ? openDatabase(url) : null;
let isolated: Awaited<ReturnType<typeof temporaryDatabase>> | undefined;
beforeAll(async () => { if (admin && url) isolated = await temporaryDatabase(url, admin.client); });
afterAll(async () => { await isolated?.[Symbol.asyncDispose](); await admin?.client.end(); });
const schema = t.Object({ text: t.String() });
const key = () => "remove-" + crypto.randomUUID();

// A missing DELETE route, lost historical content, or a live tombstone breaks this contract.
test.skipIf(!admin)("deleting a published resource revokes every version while retaining history and releases its key", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { store, plugin } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity, kind: "skill", path: "/api/skills", schema });
  const app = createApp(fixture.identity.plugin, plugin);
  const initial = await store.create(fixture.actor, { key: key(), name: "Historical guide", definition: { text: "published content" } });
  const version = await store.publishDraft(fixture.actor, initial.id, initial.revision, "Original audit note");
  let entry = (await store.get(fixture.actor, initial.id))!;
  entry = await store.setOrganizations(fixture.actor, entry.id, [fixture.scope.organizationId], entry.revision, [fixture.actor.userId]);
  entry = await store.saveDraft(fixture.actor, entry.id, { revision: entry.revision, name: "Candidate", definition: { text: "unpublished content" } });
  const response = await fixture.request(app, `/api/skills/${entry.id}`, { method: "DELETE", cookie: fixture.cookie, body: { revision: entry.revision } });
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual({ id: entry.id });
  expect(await store.get(fixture.actor, entry.id)).toBeNull();
  expect(await store.publishedVersion(version.id)).toBeNull();
  expect(await store.visible(fixture.scope, version.id)).toBeNull();
  expect(await store.currentVersion(entry.id)).toBeNull();
  const [tombstone] = await isolated!.db.execute(sql`select enabled, draft, current_version_id, deleted_at from system_resources where id = ${entry.id}`);
  expect(tombstone).toMatchObject({ enabled: false, draft: null, current_version_id: null, deleted_at: expect.any(String) });
  expect(await readGrants(isolated!.db, "skill", [entry.id])).toEqual(new Map());
  const [historical] = await isolated!.db.execute(sql`select definition, notes from system_resource_versions where id = ${version.id}`);
  expect(historical).toMatchObject({ definition: { text: "published content" }, notes: "Original audit note" });
  expect((await store.history(fixture.actor, entry.id)).filter(({ operation }) => operation === "delete")).toHaveLength(1);
  expect((await store.history(fixture.actor, entry.id)).find(({ operation }) => operation === "publish")).toMatchObject({ versionId: version.id });
  const replacement = await store.create(fixture.actor, { key: entry.key, name: "New identity", definition: { text: "replacement" } });
  expect(replacement.id).not.toBe(entry.id);
  expect(await store.get(fixture.actor, entry.id)).toBeNull();
  await expect(store.restore(fixture.actor, entry.id, version.id, entry.revision + 1)).rejects.toMatchObject({ status: 404 });
  await expect(store.setEnabled(fixture.actor, entry.id, true, entry.revision + 1)).rejects.toMatchObject({ status: 404 });
  await expect(store.saveDraft(fixture.actor, entry.id, { revision: entry.revision + 1, name: "Revived", definition: { text: "no" } })).rejects.toMatchObject({ status: 404 });
  await expect(store.publishDraft(fixture.actor, entry.id, entry.revision + 1)).rejects.toMatchObject({ status: 404 });
  expect(await store.remove(fixture.actor, entry.id, initial.revision)).toEqual({ id: entry.id });
  expect((await store.history(fixture.actor, entry.id)).filter(({ operation }) => operation === "delete")).toHaveLength(1);
  expect(await store.get(fixture.actor, replacement.id)).not.toBeNull();
});

// Missing permission/revision checks would remove a still-live draft.
test.skipIf(!admin)("resource deletion requires an administrator and a current first-delete revision", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { store, plugin } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity, kind: "agent", path: "/api/agents", schema });
  const app = createApp(fixture.identity.plugin, plugin);
  const entry = await store.create(fixture.actor, { key: key(), name: "Draft", definition: { text: "candidate" } });
  const path = `/api/agents/${entry.id}`;
  expect((await fixture.request(app, path, { method: "DELETE", body: { revision: entry.revision } })).status).toBe(401);
  expect((await fixture.request(app, path, { method: "DELETE", cookie: await fixture.signInMember(), body: { revision: entry.revision } })).status).toBe(403);
  const latest = await store.saveDraft(fixture.actor, entry.id, { revision: entry.revision, name: "Changed", definition: { text: "new" } });
  expect((await fixture.request(app, path, { method: "DELETE", cookie: fixture.cookie, body: { revision: entry.revision } })).status).toBe(409);
  expect(await store.get(fixture.actor, entry.id)).toEqual(latest);
  expect((await fixture.request(app, path, { method: "DELETE", cookie: fixture.cookie, body: { revision: latest.revision } })).status).toBe(200);
  expect((await fixture.request(app, path, { method: "DELETE", cookie: await fixture.signInMember(), body: { revision: latest.revision } })).status).toBe(403);
});

// Removing tombstones from trusted references must not collect live withdrawn snapshots.
test.skipIf(!admin)("trusted stored definitions retain all live drafts and historical versions but exclude deleted resources", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const store = createSystemPublications<{ text: string }>({ db: isolated!.db, identity: fixture.identity, kind: "mcp" });
  const draft = await store.create(fixture.actor, { key: key(), name: "Keep", definition: { text: "withdrawn" } });
  const version = await store.publishDraft(fixture.actor, draft.id, draft.revision);
  await store.withdraw(fixture.actor, draft.id, version.id, draft.revision + 1);
  await store.saveDraft(fixture.actor, draft.id, { revision: draft.revision + 2, name: "Candidate", definition: { text: "live draft" } });
  const removed = await store.create(fixture.actor, { key: key(), name: "Remove", definition: { text: "collected" } });
  await store.remove(fixture.actor, removed.id, removed.revision);
  const definitions = await store.storedDefinitions();
  expect(definitions).toContainEqual({ text: "withdrawn" });
  expect(definitions).toContainEqual({ text: "live draft" });
  expect(definitions).not.toContainEqual({ text: "collected" });
});

// Hooks must respect the commit boundary and retries must be able to finish runtime cleanup.
test.skipIf(!admin)("delete hooks roll back owned data failures and retry runtime cleanup after durable deletion", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const deps = { db: isolated!.db, identity: fixture.identity, kind: "mcp" as const };
  const base = createSystemPublications<{ text: string }>(deps);
  const entry = await base.create(fixture.actor, { key: key(), name: "Original", definition: { text: "secret reference" } });
  const failing = createSystemPublications<{ text: string }>({ ...deps,
    async deleteResource(context) {
      await context.connection.execute(sql`update system_resources set name = 'Changed inside transaction' where id = ${context.resourceId}`);
      throw new Error("Owned cleanup failed");
    },
  });
  await expect(failing.remove(fixture.actor, entry.id, entry.revision)).rejects.toThrow("Owned cleanup failed");
  expect(await base.get(fixture.actor, entry.id)).toEqual(entry);
  const runtime = new Set([entry.id]);
  let unavailable = true;
  const cleanup = createSystemPublications<{ text: string }>({ ...deps,
    async afterDelete(context) {
      const [row] = await isolated!.db.execute(sql`select deleted_at from system_resources where id = ${context.resourceId}`);
      if (!row?.deleted_at) throw new Error("Deletion was not committed");
      if (unavailable) throw new Error("sensitive runtime error must not reach clients");
      runtime.delete(context.resourceId);
    },
  });
  await expect(cleanup.remove(fixture.actor, entry.id, entry.revision)).rejects.toMatchObject({ status: 503, message: "Resource deleted; runtime cleanup failed; retry deletion" });
  expect(await base.get(fixture.actor, entry.id)).toBeNull();
  expect(runtime.has(entry.id)).toBe(true);
  unavailable = false;
  await cleanup.remove(fixture.actor, entry.id, entry.revision);
  expect(runtime.has(entry.id)).toBe(false);
});

test.skipIf(!admin)("legacy deletion of an unpublished draft cleans owned data and retries committed runtime cleanup", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  await isolated!.db.execute(sql`create table legacy_delete_owned_data (resource_id uuid primary key, secret text not null)`);
  const runtime = new Set<string>();
  let unavailable = true;
  const { store, plugin } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity,
    kind: "mcp", path: "/api/mcp", schema,
    deleteResource: async ({ resourceId, connection }) => {
      await connection.execute(sql`delete from legacy_delete_owned_data where resource_id = ${resourceId}`);
    },
    async afterDelete({ resourceId }) {
      const [row] = await isolated!.db.execute(sql`select deleted_at from system_resources where id = ${resourceId}`);
      if (!row?.deleted_at) throw new Error("Deletion was not committed");
      if (unavailable) throw new Error("Cleanup unavailable");
      runtime.delete(resourceId);
    },
  });
  const app = createApp(fixture.identity.plugin, plugin);
  const entry = await store.create(fixture.actor, { key: key(), name: "Legacy draft", definition: { text: "owned secret" } });
  await isolated!.db.execute(sql`insert into legacy_delete_owned_data values (${entry.id}, 'sensitive configuration')`);
  runtime.add(entry.id);
  const path = `/api/mcp/${entry.id}/draft`;
  const response = await fixture.request(app, path, { method: "DELETE", cookie: fixture.cookie, body: { revision: entry.revision } });
  expect(response.status).toBe(503);
  expect((await response.json()).error).toMatchObject({ message: "Resource deleted; runtime cleanup failed; retry deletion" });
  expect(await isolated!.db.execute(sql`select * from legacy_delete_owned_data where resource_id = ${entry.id}`)).toHaveLength(0);
  const [tombstone] = await isolated!.db.execute(sql`select enabled, draft, current_version_id from system_resources where id = ${entry.id}`);
  expect(tombstone).toMatchObject({ enabled: false, draft: null, current_version_id: null });
  expect(runtime.has(entry.id)).toBe(true);
  unavailable = false;
  expect((await fixture.request(app, path, { method: "DELETE", cookie: fixture.cookie, body: { revision: entry.revision } })).status).toBe(200);
  expect(runtime.has(entry.id)).toBe(false);
  const history = await store.history(fixture.actor, entry.id);
  expect(history.filter(({ operation }) => operation === "deleteDraft")).toHaveLength(1);
  expect(history.filter(({ operation }) => operation === "delete")).toHaveLength(0);
});

test.skipIf(!admin)("legacy draft deletion rolls back full cleanup failures while published draft discard preserves the resource", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const store = createSystemPublications<{ text: string }>({ db: isolated!.db, identity: fixture.identity, kind: "agent",
    async deleteResource({ resourceId, connection }) {
      await connection.execute(sql`update system_resources set name = 'Must roll back' where id = ${resourceId}`);
      throw new Error("Full cleanup failed");
    },
    afterDelete: async () => { throw new Error("Published draft discard must not run runtime cleanup"); },
    validateDelete: async ({ resourceId, connection }) => {
      await connection.execute(sql`update system_resources set name = 'Draft discarded' where id = ${resourceId}`);
    },
  });
  const entry = await store.create(fixture.actor, { key: key(), name: "Legacy draft", definition: { text: "candidate" } });
  await expect(store.removeDraft(fixture.actor, entry.id, entry.revision)).rejects.toThrow("Full cleanup failed");
  expect(await store.get(fixture.actor, entry.id)).toEqual(entry);
  const version = await store.publishDraft(fixture.actor, entry.id, entry.revision);
  const candidate = await store.saveDraft(fixture.actor, entry.id, { revision: entry.revision + 1, name: "Candidate", definition: { text: "next" } });
  await store.removeDraft(fixture.actor, entry.id, candidate.revision);
  expect(await store.get(fixture.actor, entry.id)).toMatchObject({ name: "Draft discarded", draft: null, enabled: true,
    currentVersionId: version.id, versions: [version] });
  expect((await store.publishedVersion(version.id))?.version).toEqual(version);
});

// Deleted dependencies must revoke every runtime pin while preserving the Agent configuration.
test.skipIf(!admin)("deleting a dependency invalidates Agent runtime and publication without rewriting its pins", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const deps = { db: isolated!.db, identity: fixture.identity };
  const skills = createSystemPublications<{ name: string }>({ ...deps, kind: "skill" });
  const mcp = createSystemPublications<{ text: string }>({ ...deps, kind: "mcp" });
  const agents = createAgentsModule({ ...deps, skills, mcp });
  const app = createApp(fixture.identity.plugin, agents.plugin);
  const call = (path: string, method = "GET", body?: object) => fixture.request(app, "/api/agents" + path, { method, body, cookie: fixture.cookie });
  const write = async <T>(path: string, method: string, body: object): Promise<T> => {
    const response = await call(path, method, body);
    expect(response.status, await response.clone().text()).toBe(path === "" ? 201 : 200);
    return (await response.json()).data;
  };
  type Entry = SystemResourceEntry<AgentDraft, AgentDefinition>;
  const skill = await skills.create(fixture.actor, { key: key(), name: "Guide", definition: { name: "guide" } });
  const version = await skills.publishDraft(fixture.actor, skill.id, skill.revision);
  await skills.setOrganizations(fixture.actor, skill.id, [fixture.scope.organizationId], skill.revision + 1);
  const remote = await mcp.create(fixture.actor, { key: key(), name: "Tool", definition: { text: "retained" } });
  const remoteVersion = await mcp.publishDraft(fixture.actor, remote.id, remote.revision);
  await mcp.setOrganizations(fixture.actor, remote.id, [fixture.scope.organizationId], remote.revision + 1);
  const remoteBefore = await mcp.get(fixture.actor, remote.id);
  const agent = await write<Entry>("", "POST", { key: key(), name: "Helper", definition: {
    description: "Help", instructions: "Use guide", skills: [skill.id], mcp: [remote.id],
  } });
  const published = await write<SystemVersion<AgentDefinition>>(`/${agent.id}/publish`, "POST", { revision: agent.revision });
  const configured = await write<Entry>(`/${agent.id}/organizations`, "PATCH", { organizationIds: [fixture.scope.organizationId], revision: agent.revision + 1 });
  expect((await agents.roster(fixture.scope)).some(({ resource }) => resource.id === agent.id)).toBe(true);
  await skills.remove(fixture.actor, skill.id, skill.revision + 2);
  expect((await agents.roster(fixture.scope)).some(({ resource }) => resource.id === agent.id)).toBe(false);
  expect(await agents.canUseSkill(fixture.scope, published.id, version.id)).toBe(false);
  expect(await agents.canUseSkillVersion(fixture.scope, version.id)).toBe(false);
  expect(await agents.canUseMcp(fixture.scope, published.id, remoteVersion.id)).toBe(false);
  expect((await (await call(`/${agent.id}`)).json()).data).toEqual(configured);
  const catalog = { skills: [], mcp: [{ id: remote.id, name: remote.name, enabled: true, currentVersionId: remoteVersion.id,
    organizationIds: [fixture.scope.organizationId], versions: [{ id: remoteVersion.id, number: 1, withdrawnAt: null }] }] };
  const retained = toAgentDraft(published.definition, catalog);
  expect(retained.skills).toEqual([version.id]);
  expect(findUnavailableDependencies(published.definition, catalog)).toEqual(["引用的 Skill 版本不存在"]);
  const candidate = await write<Entry>(`/${agent.id}/draft`, "PUT", { revision: configured.revision, name: "Retained", definition: retained });
  expect((await call(`/${agent.id}/publish`, "POST", { revision: candidate.revision })).status).toBe(422);
  expect((await call(`/${agent.id}`, "DELETE", { revision: candidate.revision })).status).toBe(200);
  expect(await skills.get(fixture.actor, skill.id)).toBeNull();
  expect(await mcp.get(fixture.actor, remote.id)).toEqual(remoteBefore);
  expect((await mcp.publishedVersion(remoteVersion.id))?.version.definition).toEqual({ text: "retained" });
});
