import { setUserRole, syncAuthorization } from "@mothership/authorization";
import { temporaryDatabase } from "./temporary-database";
import { afterAll, expect, test } from "bun:test";
import * as publications from "@mothership/publications";
import { t } from "elysia";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : null;
afterAll(() => database?.client.end());

const uniqueKey = () => "system-" + crypto.randomUUID().slice(0, 18);
const schema = t.Object({ text: t.String() });

test.skipIf(!database)("system drafts are platform-only and publish without giving any organization access", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db);
  const { plugin, store } = publications.systemPublicationRoutes({ db: database.db, identity: fixture.identity,
    kind: "skill", path: "/api/skills", schema });
  const app = createApp(fixture.identity.plugin, plugin);
  const path = "/api/skills", cookie = fixture.cookie;
  const input = { key: uniqueKey() + "-long-skill-identifier-for-directory", name: "Guidelines", definition: { text: "v1" } };
  expect((await fixture.request(app, path)).status).toBe(401);
  const memberCookie = await fixture.signInMember();
  expect((await fixture.request(app, path, { cookie: memberCookie })).status).toBe(403);
  expect((await fixture.request(app, path, { cookie: memberCookie, body: input })).status).toBe(403);
  await expect(store.create({ ...fixture.actor, platformAdmin: false, permissions: {} }, input)).rejects.toMatchObject({ status: 403 });
  const opened = await fixture.request(app, path, { cookie, body: input });
  expect(opened.status).toBe(201);
  const draft = (await opened.json()).data as Awaited<ReturnType<typeof store.create>>;
  expect(draft).toMatchObject({ enabled: true, organizationIds: [], currentVersionId: null,
    draft: { definition: input.definition, revision: 1 }, versions: [] });
  expect(await store.currentVersion(draft.id)).toBeNull();
  const publication = await fixture.request(app, `${path}/${draft.id}/publish`, { cookie, body: { revision: draft.revision } });
  expect(publication.status).toBe(200);
  const version = (await publication.json()).data as { id: string };
  expect(version.id).not.toBe(draft.id);
  expect(await store.publishedVersion(version.id)).toMatchObject({ version: { definition: input.definition } });
  expect(await store.visible(fixture.scope, version.id)).toBeNull();
  expect((await store.current(fixture.scope)).some(({ resource }) => resource.id === draft.id)).toBe(false);
  expect(await store.get(fixture.actor, draft.id)).toMatchObject({ draft: null, organizationIds: [], currentVersionId: version.id });
});

test.skipIf(!database)("organization grants cover every version and withdrawing current does not select a historical version", async () => {
  if (!database) return;
  const first = await enterpriseFixture(database.db);
  const second = await enterpriseFixture(database.db);
  const { actor } = first;
  const store = publications.createSystemPublications<{ text: string }>({ db: database.db, identity: first.identity, kind: "skill" });
  const draft = await store.create(actor, { key: uniqueKey(), name: "Stable", definition: { text: "first" } });
  const entry = async () => (await store.get(actor, draft.id))!;
  const initial = await store.publishDraft(actor, draft.id, draft.revision);
  await expect(store.setOrganizations(actor, draft.id, [crypto.randomUUID()], (await entry()).revision)).rejects.toThrow("organization");
  const scoped = await store.setOrganizations(actor, draft.id, [first.scope.organizationId], (await entry()).revision);
  const candidate = await store.saveDraft(actor, draft.id, { name: "Second", definition: { text: "second" }, revision: scoped.revision });
  expect(candidate.organizationIds).toEqual([first.scope.organizationId]);
  expect(await store.currentVersion(draft.id)).toMatchObject({ version: { id: initial.id, name: "Stable" } });
  const next = await store.publishDraft(actor, draft.id, candidate.revision);
  expect(await store.visible(first.scope, initial.id)).toMatchObject({ version: { definition: { text: "first" } } });
  expect(await store.visible(second.scope, next.id)).toBeNull();
  expect(await store.visible({ ...first.scope, memberId: second.scope.memberId }, next.id)).toBeNull();
  const memberPath = `/api/organizations/${first.scope.organizationId}/members/${first.scope.memberId}`;
  const memberActive = (active: boolean) => first.request(first.identity.plugin, memberPath,
    { cookie: first.cookie, method: "PATCH", body: { active } });
  expect((await memberActive(false)).status).toBe(200);
  expect(await store.visible(first.scope, next.id)).toBeNull();
  expect((await memberActive(true)).status).toBe(200);
  await store.withdraw(actor, draft.id, next.id, (await entry()).revision);
  expect(await store.currentVersion(draft.id)).toBeNull();
  expect((await store.current(first.scope)).some(({ resource }) => resource.id === draft.id)).toBe(false);
  expect((await store.publishedTo(first.scope)).filter(({ resource }) => resource.id === draft.id).map(({ version }) => version.id)).toEqual([initial.id]);
  await store.restore(actor, draft.id, next.id, (await entry()).revision);
  expect(await store.currentVersion(draft.id)).toMatchObject({ version: { id: next.id } });
  await store.setOrganizations(actor, draft.id, null, (await entry()).revision);
  expect(await store.visible(second.scope, initial.id)).not.toBeNull();
  expect((await second.request(second.identity.plugin, `/api/organizations/${second.scope.organizationId}`,
    { cookie: second.cookie, method: "PATCH", body: { active: false } })).status).toBe(200);
  expect(await store.visible(second.scope, initial.id)).toBeNull();
  await store.setEnabled(actor, draft.id, false, (await entry()).revision);
  expect(await store.visible(first.scope, initial.id)).toBeNull();
  const offlineDraft = await store.saveDraft(actor, draft.id, { name: "Offline", definition: { text: "third" }, revision: (await entry()).revision });
  const offlineVersion = await store.publishDraft(actor, draft.id, offlineDraft.revision);
  expect(await store.get(actor, draft.id)).toMatchObject({ enabled: false, currentVersionId: offlineVersion.id });
  expect(await store.visible(first.scope, offlineVersion.id)).toBeNull();
  await store.setEnabled(actor, draft.id, true, (await entry()).revision);
  expect(await store.visible(first.scope, offlineVersion.id)).not.toBeNull();
  await store.setOrganizations(actor, draft.id, [], (await entry()).revision);
  expect(await store.visible(first.scope, initial.id)).toBeNull();
  expect(await store.visible(first.scope, next.id)).toBeNull();
  await expect(store.removeDraft(actor, draft.id, (await entry()).revision)).rejects.toThrow("no draft");
  expect((await store.history(actor, draft.id)).map(({ operation }) => operation)).toEqual(expect.arrayContaining([
    "create", "saveDraft", "publish", "organizations", "enabled", "withdraw", "restore",
  ]));
});

test.skipIf(!database)("competing updates share one revision and failed scope validation rolls back the publication", async () => {
  if (!database) return;
  const { identity, actor, scope } = await enterpriseFixture(database.db);
  const store = publications.createSystemPublications<{ text: string }, { content: string }>({ db: database.db, identity, kind: "agent",
    preparePublish: (draft) => ({ content: draft.text }),
    validateOrganizations({ organizationIds, versions }) {
      if (organizationIds?.length && versions.some(({ definition }) => definition.content === "invalid")) throw new Error("Invalid dependency");
    },
    validateDelete({ entry }) {
      if (entry?.draft?.definition.text === "referenced") throw new Error("Existing reference");
    },
  });
  const draft = await store.create(actor, { key: uniqueKey(), name: "Candidate", definition: { text: "first" } });
  const grant = await store.setOrganizations(actor, draft.id, [scope.organizationId], draft.revision);
  expect(grant.draft?.revision).toBe(draft.draft?.revision);
  const results = await Promise.allSettled(["invalid", "invalid"].map((text) => store.saveDraft(actor, draft.id,
    { revision: grant.revision, name: "Candidate", definition: { text } })));
  expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  const saved = (await store.get(actor, draft.id))!;
  await expect(store.publishDraft(actor, draft.id, grant.revision)).rejects.toThrow("revision");
  await expect(store.publishDraft(actor, draft.id, saved.revision)).rejects.toThrow("Invalid dependency");
  expect(await store.get(actor, draft.id)).toEqual(saved);
  const revoked = await store.setOrganizations(actor, draft.id, [], saved.revision);
  expect((await store.publishDraft(actor, draft.id, revoked.revision)).definition).toEqual({ content: "invalid" });
  const referenced = await store.create(actor, { key: uniqueKey(), name: "Reference", definition: { text: "referenced" } });
  await expect(store.removeDraft(actor, referenced.id, referenced.revision)).rejects.toThrow("Existing reference");
  const detached = await store.saveDraft(actor, referenced.id, { revision: referenced.revision, name: "Detached", definition: { text: "detached" } });
  expect(await store.removeDraft(actor, referenced.id, detached.revision)).toEqual({ id: referenced.id });
  expect(await store.get(actor, referenced.id)).toBeNull();
  expect((await store.history(actor, referenced.id))[0]?.operation).toBe("deleteDraft");
});

test.skipIf(!database)("personal grants follow the account, combine with organizations, and never authorize administration", async () => {
  if (!database) return;
  const first = await enterpriseFixture(database.db), other = await enterpriseFixture(database.db);
  const { identity, scope, actor, cookie, request } = first;
  const userId = (await identity.activeMember(scope.organizationId, scope.memberId))!.userId;
  const { token } = await (await request(identity.plugin, `/api/organizations/${other.scope.organizationId}/invitations`, {
    cookie, body: { email: first.subscriber, role: "member" },
  })).json();
  const { id: memberId } = await (await request(identity.plugin, "/api/invitations/accept", {
    cookie: await first.signInMember(), body: { token },
  })).json();
  const second = { organizationId: other.scope.organizationId, memberId };
  const { plugin, store } = publications.systemPublicationRoutes({ db: database.db, identity, kind: "skill", path: "/api/skills", schema });
  const draft = await store.create(actor, { key: uniqueKey(), name: "Scoped", definition: { text: "v1" } });
  const version = await store.publishDraft(actor, draft.id, draft.revision);
  const grant = async (revision: number, organizationIds: string[] | null, userIds?: string[]) =>
    request(plugin, `/api/skills/${draft.id}/organizations`, { method: "PATCH", cookie, body: { revision, organizationIds, userIds } });
  const revision = draft.revision + 1;
  expect((await grant(revision, [], ["unknown"])).status).toBe(400);
  const both = await grant(revision, [scope.organizationId], [userId, userId]);
  expect(await both.json()).toMatchObject({ userIds: [userId], organizationIds: [scope.organizationId] });
  expect((await grant(revision, [], [])).status).toBe(409);
  expect(await store.visible(second, version.id)).not.toBeNull();
  expect(await store.visible(other.scope, version.id)).toBeNull();
  const forged = { ...other.scope, userId };
  expect(await store.visible(forged, version.id)).toBeNull();
  expect((await store.current(second)).find(row => row.resource.id === draft.id)?.resource.userIds).toBeUndefined();
  expect((await grant(revision + 1, [scope.organizationId], [])).ok).toBe(true);
  expect(await store.visible(second, version.id)).toBeNull();
  expect(await store.visible(scope, version.id)).not.toBeNull();
  expect((await grant(revision + 2, null, [userId])).ok).toBe(true);
  expect((await grant(revision + 3, [])).ok).toBe(true);
  expect(await store.visible(second, version.id)).not.toBeNull();
  expect(await store.visible(other.scope, version.id)).toBeNull();
  expect((await store.history(actor, draft.id))[0]?.details).toMatchObject({ organizationIds: [], userIds: [userId] });
  expect((await request(plugin, "/api/skills", { cookie: await first.signInMember() })).status).toBe(403);
  expect((await grant(revision + 4, [], [])).ok).toBe(true);
  expect(await store.visible(scope, version.id)).toBeNull();
  expect(await store.authorizedVersions(second, [version.id])).toEqual([]);
});

test.skipIf(!database)("read, grant, publish and activation are distinct, including revocation after actor resolution", async () => {
  if (!database) return;
  await using isolated = await temporaryDatabase(url!, database.client);
  const { db } = isolated;
  const { identity, actor, signInMember, scope, request } = await enterpriseFixture(db);
  await syncAuthorization(db, { roles: [
    { key: "platform_admin", name: "Administrator", scope: "platform", permissions: [{ key: "*", scope: "all" }] },
    { key: "admin", name: "Owner", scope: "organization", permissions: [{ key: "*", scope: "organization" }] },
    { key: "member", name: "Member", scope: "organization", permissions: [] },
    { key: "reader", name: "Reader", scope: "platform", permissions: [{ key: "skill.read", scope: "all" }] },
    { key: "editor", name: "Grant editor", scope: "platform", permissions: [{ key: "skill.grant", scope: "all" }] },
  ] });
  const { plugin, store } = publications.systemPublicationRoutes({ db, identity, kind: "skill", path: "/api/skills", schema });
  const item = await store.create(actor, { key: uniqueKey(), name: "Private", definition: { text: "private" } });
  const cookie = await signInMember(), member = (await identity.activeMember(scope.organizationId, scope.memberId))!;
  const call = (path: string, method: string, body?: object) => request(plugin, "/api/skills/" + item.id + path, { method, cookie, body });
  const grants = { revision: item.revision, organizationIds: null, userIds: [member.userId] };
  await setUserRole(db, member.userId, "reader");
  expect((await call("", "GET")).status).toBe(200);
  expect((await call("/history", "GET")).status).toBe(200);
  expect((await call("/organizations", "PATCH", grants)).status).toBe(403);
  expect((await call("/enabled", "PATCH", { revision: item.revision, enabled: false })).status).toBe(403);
  expect((await call("/publish", "POST", { revision: item.revision })).status).toBe(403);
  expect((await call("", "DELETE", { revision: item.revision })).status).toBe(403);

  await setUserRole(db, member.userId, "editor");
  expect((await call("", "GET")).status).toBe(403);
  expect(await (await call("/organizations", "PATCH", grants)).json()).toEqual({ id: item.id, revision: item.revision + 1 });
  const stale = (await identity.actor(new Headers({ cookie })))!;
  await setUserRole(db, member.userId, null);
  await expect(store.setOrganizations(stale, item.id, [], item.revision + 1, [])).rejects.toMatchObject({ status: 403 });
  const version = await store.publishDraft(actor, item.id, item.revision + 1);
  expect(await store.visible(scope, version.id)).toBeNull();
});
