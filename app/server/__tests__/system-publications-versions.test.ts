import { afterAll, beforeAll, expect, test } from "bun:test";
import { systemPublicationRoutes } from "@mothership/publications";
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
const uniqueKey = () => "version-" + crypto.randomUUID().slice(0, 18);

test.skipIf(!admin)("publication notes survive detail and list reads, and missing notes remain null", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { plugin, store } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity,
    kind: "skill", path: "/api/skills", schema });
  const app = createApp(fixture.identity.plugin, plugin);
  const draft = await store.create(fixture.actor, { key: uniqueKey(), name: "Notes", definition: { text: "first" } });
  const path = `/api/skills/${draft.id}`;
  const notes = "  修正说明\n保留原始内容  ";
  const response = await fixture.request(app, path + "/publish", { cookie: fixture.cookie, body: { revision: draft.revision, notes } });
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({ notes });
  expect((await store.get(fixture.actor, draft.id))?.versions[0]).toMatchObject({ notes });
  const versions = await fixture.request(app, path + "/versions", { cookie: fixture.cookie });
  expect((await versions.json()).data).toMatchObject([{ notes }]);
  const saved = await store.saveDraft(fixture.actor, draft.id, { revision: draft.revision + 1, name: "Next", definition: { text: "second" } });
  const tooLong = await fixture.request(app, path + "/publish", { cookie: fixture.cookie,
    body: { revision: saved.revision, notes: "a".repeat(2001) } });
  expect(tooLong.status).toBe(422);
  expect((await store.get(fixture.actor, draft.id))?.versions).toHaveLength(1);
  const next = await fixture.request(app, path + "/publish", { cookie: fixture.cookie, body: { revision: saved.revision } });
  expect(next.status).toBe(200);
  expect((await next.json()).data).toMatchObject({ notes: null });
});

test.skipIf(!admin)("copying a historical version creates a candidate through the domain converter and preserves live policy", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { plugin, store } = systemPublicationRoutes<typeof schema, { content: string }>({ db: isolated!.db,
    identity: fixture.identity, kind: "agent", path: "/api/agents", schema,
    preparePublish: (draft) => ({ content: draft.text }),
    async copyVersionToDraft(context, source) {
      if (context.actor.userId !== fixture.actor.userId || context.resourceId !== source.resourceId) throw new Error("Wrong conversion context");
      await context.connection.execute(sql`select 1`);
      return { text: source.definition.content };
    },
  });
  const app = createApp(fixture.identity.plugin, plugin);
  const initial = await store.create(fixture.actor, { key: uniqueKey(), name: "Original", definition: { text: "first" } });
  const first = await store.publishDraft(fixture.actor, initial.id, initial.revision);
  let current = (await store.get(fixture.actor, initial.id))!;
  current = await store.setOrganizations(fixture.actor, initial.id, [fixture.scope.organizationId], current.revision);
  current = await store.saveDraft(fixture.actor, initial.id, { name: "Live", definition: { text: "second" }, revision: current.revision });
  const latest = await store.publishDraft(fixture.actor, initial.id, current.revision);
  current = await store.setEnabled(fixture.actor, initial.id, false, current.revision + 1);
  const response = await fixture.request(app, `/api/agents/${initial.id}/versions/${first.id}/copy-draft`,
    { cookie: fixture.cookie, body: { revision: current.revision } });
  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({ name: "Live", enabled: false, organizationIds: [fixture.scope.organizationId],
    currentVersionId: latest.id, revision: current.revision + 1,
    draft: { name: "Original", definition: { text: "first" }, revision: current.revision + 1 } });
  const copied = (await store.get(fixture.actor, initial.id))!;
  expect(copied.versions).toEqual(current.versions);
  expect((await store.history(fixture.actor, initial.id))[0]).toMatchObject({ operation: "copyDraft", versionId: first.id });
  expect(await store.currentVersion(initial.id)).toBeNull();
  const republished = await store.publishDraft(fixture.actor, initial.id, copied.revision);
  expect(republished).toMatchObject({ number: 3, name: "Original", definition: { content: "first" }, notes: null });
  expect(republished.id).not.toBe(first.id);
});

test.skipIf(!admin)("copy draft rejects unauthorized, stale, foreign and withdrawn sources without changing resources", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { plugin, store } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity,
    kind: "skill", path: "/api/skills", schema, copyVersionToDraft: (_context, source) => source.definition });
  const app = createApp(fixture.identity.plugin, plugin);
  const draft = await store.create(fixture.actor, { key: uniqueKey(), name: "First", definition: { text: "one" } });
  const first = await store.publishDraft(fixture.actor, draft.id, draft.revision);
  const other = await store.create(fixture.actor, { key: uniqueKey(), name: "Other", definition: { text: "two" } });
  const foreign = await store.publishDraft(fixture.actor, other.id, other.revision);
  const before = (await store.get(fixture.actor, draft.id))!;
  const path = `/api/skills/${draft.id}/versions/${first.id}/copy-draft`;
  expect((await fixture.request(app, path, { body: { revision: before.revision } })).status).toBe(401);
  expect((await fixture.request(app, path, { cookie: await fixture.signInMember(), body: { revision: before.revision } })).status).toBe(403);
  expect((await fixture.request(app, path, { cookie: fixture.cookie, body: { revision: before.revision - 1 } })).status).toBe(409);
  expect((await fixture.request(app, `/api/skills/${draft.id}/versions/${foreign.id}/copy-draft`,
    { cookie: fixture.cookie, body: { revision: before.revision } })).status).toBe(404);
  expect(await store.get(fixture.actor, draft.id)).toEqual(before);
  await store.withdraw(fixture.actor, draft.id, first.id, before.revision);
  const withdrawn = (await store.get(fixture.actor, draft.id))!;
  expect((await fixture.request(app, path, { cookie: fixture.cookie, body: { revision: withdrawn.revision } })).status).toBe(409);
  expect(await store.get(fixture.actor, draft.id)).toEqual(withdrawn);
});

test.skipIf(!admin)("copy draft needs an explicit converter and conversion failure rolls back its transaction", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { plugin, store } = systemPublicationRoutes<typeof schema, { content: string }>({ db: isolated!.db,
    identity: fixture.identity, kind: "agent", path: "/api/agents", schema, preparePublish: (draft) => ({ content: draft.text }) });
  const app = createApp(fixture.identity.plugin, plugin);
  const draft = await store.create(fixture.actor, { key: uniqueKey(), name: "Unconvertible", definition: { text: "one" } });
  const version = await store.publishDraft(fixture.actor, draft.id, draft.revision);
  const before = (await store.get(fixture.actor, draft.id))!;
  const response = await fixture.request(app, `/api/agents/${draft.id}/versions/${version.id}/copy-draft`,
    { cookie: fixture.cookie, body: { revision: before.revision } });
  expect(response.status).toBe(409);
  expect((await response.json()).error).toMatchObject({ message: expect.stringMatching(/convert|support/i) });
  expect(await store.get(fixture.actor, draft.id)).toEqual(before);

  const converted = systemPublicationRoutes<typeof schema, { content: string }>({ db: isolated!.db, identity: fixture.identity,
    kind: "agent", path: "/api/agents", schema, preparePublish: (draft) => ({ content: draft.text }),
    async copyVersionToDraft(context) {
      await context.connection.execute(sql`update system_resources set name = 'Must roll back' where id = ${draft.id}`);
      throw new Error("Conversion failed");
    },
  });
  await expect(converted.store.copyVersionToDraft(fixture.actor, draft.id, version.id, before.revision)).rejects.toThrow("Conversion failed");
  expect(await store.get(fixture.actor, draft.id)).toEqual(before);
});

test.skipIf(!admin)("discarding a published resource's candidate preserves its versions and live policy", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const { store } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity, kind: "skill", path: "/api/skills", schema });
  const initial = await store.create(fixture.actor, { key: uniqueKey(), name: "First", definition: { text: "live" } });
  await store.publishDraft(fixture.actor, initial.id, initial.revision);
  let current = (await store.get(fixture.actor, initial.id))!;
  current = await store.setOrganizations(fixture.actor, initial.id, [fixture.scope.organizationId], current.revision);
  current = await store.saveDraft(fixture.actor, initial.id, { revision: current.revision, name: "Candidate", definition: { text: "unpublished" } });
  await expect(store.removeDraft(fixture.actor, initial.id, current.revision - 1)).rejects.toThrow("revision changed");
  await store.removeDraft(fixture.actor, initial.id, current.revision);
  expect(await store.get(fixture.actor, initial.id)).toEqual({ ...current, draft: null, revision: current.revision + 1, updatedAt: expect.any(Date) });
  expect((await store.currentVersion(initial.id))?.version.definition).toEqual({ text: "live" });
  await expect(store.removeDraft(fixture.actor, initial.id, current.revision + 1)).rejects.toThrow("no draft");
  const unshared = await store.create(fixture.actor, { key: uniqueKey(), name: "Unpublished", definition: { text: "only draft" } });
  await store.removeDraft(fixture.actor, unshared.id, unshared.revision);
  expect(await store.get(fixture.actor, unshared.id)).toBeNull();
});

test.skipIf(!admin)("audit records retain the actual administrator, version and policy at the time of each change", async () => {
  const fixture = await enterpriseFixture(isolated!.db);
  const other = await enterpriseFixture(isolated!.db);
  const { store } = systemPublicationRoutes({ db: isolated!.db, identity: fixture.identity, kind: "skill", path: "/api/skills", schema });
  const initial = await store.create(fixture.actor, { key: uniqueKey(), name: "Audited", definition: { text: "private-body-123" } });
  const first = await store.publishDraft(fixture.actor, initial.id, initial.revision);
  let current = (await store.get(fixture.actor, initial.id))!;
  current = await store.setOrganizations(fixture.actor, initial.id, [fixture.scope.organizationId], current.revision);
  current = await store.setEnabled(other.actor, initial.id, false, current.revision);
  await store.setOrganizations(other.actor, initial.id, [], current.revision);
  const history = await store.history(fixture.actor, initial.id);
  expect(history.find((event) => event.operation === "publish")).toMatchObject({ versionId: first.id,
    userId: fixture.actor.userId, details: { actorEmail: fixture.actor.email, versionNumber: 1 } });
  expect(history.find((event) => event.operation === "enabled")).toMatchObject({ userId: other.actor.userId,
    details: { actorEmail: other.actor.email, enabled: false } });
  expect(history.filter((event) => event.operation === "organizations").map((event) => event.details)).toEqual([
    { actorEmail: other.actor.email, organizationIds: [], userIds: [] },
    { actorEmail: fixture.actor.email, organizationIds: [fixture.scope.organizationId], userIds: [] },
  ]);
  expect(JSON.stringify(history)).not.toContain("private-body-123");
});
