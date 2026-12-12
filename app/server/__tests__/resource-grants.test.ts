import { createSystemPublications } from "@mothership/publications";
import { enterpriseFixture } from "./enterprise-fixture";
import { expect, test } from "bun:test";
import { grantedTo, readGrants, replaceGrants } from "@mothership/authorization/acl";
import { sql } from "drizzle-orm";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
test.skipIf(!url)("resource grants combine independent organization and user paths within resource kind", async () => {
  const { client } = openDatabase(url!);
  try {
    await using isolated = await temporaryDatabase(url!, client);
    const { db } = isolated;
    const id = crypto.randomUUID(), a = crypto.randomUUID(), b = crypto.randomUUID();
    const visible = async (org: string, userId: string, kind = "knowledge") => {
      const [row] = await db.execute(sql`select ${grantedTo(kind, sql`${id}::uuid`, org, userId)} as allowed`);
      return row!.allowed;
    };
    expect(await visible(a, "alice")).toBe(false);
    await replaceGrants(db, "knowledge", id, { organizationIds: [a, a], userIds: ["alice", "alice"] });
    expect(await visible(a, "bob")).toBe(true);
    expect(await visible(b, "alice")).toBe(true);
    expect(await visible(b, "bob")).toBe(false);
    expect(await visible(a, "alice", "skill")).toBe(false);
    await replaceGrants(db, "knowledge", id, { organizationIds: [a], userIds: [] });
    expect(await visible(b, "alice")).toBe(false);
    expect(await visible(a, "alice")).toBe(true);
    await replaceGrants(db, "knowledge", id, { organizationIds: null, userIds: ["alice"] });
    expect(await visible(crypto.randomUUID(), "bob")).toBe(true);
    expect((await readGrants(db, "knowledge", [id])).get(id)).toEqual({ organizationIds: null, userIds: ["alice"] });
  } finally {
    await client.end();
  }
});

test.skipIf(!url)("all published resource kinds use the same personal and organization decisions", async () => {
  const { client } = openDatabase(url!);
  try {
    await using isolated = await temporaryDatabase(url!, client);
    const { db } = isolated;
    const first = await enterpriseFixture(db);
    const second = await enterpriseFixture(db);
    const third = await enterpriseFixture(db);
    const { actor, identity, scope } = first;
    const target = (await identity.activeMember(second.scope.organizationId, second.scope.memberId))!;
    const { token } = await (await first.request(identity.plugin, `/api/organizations/${scope.organizationId}/invitations`, {
      cookie: first.cookie, body: { email: second.subscriber, role: "member" },
    })).json() as { token: string };
    const accepted = await second.request(identity.plugin, "/api/invitations/accept", {
      cookie: await second.signInMember(), body: { token },
    });
    expect(accepted.status).toBe(200);
    const shared = { ...scope, memberId: (await accepted.json() as { id: string }).id };
    for (const kind of ["skill", "mcp", "agent", "knowledge", "plugin"] as const) {
      const store = createSystemPublications<{ content: string }>({ db, identity, kind });
      const draft = await store.create(actor, { name: kind, key: "acl-" + kind, definition: { content: "v1" } });
      const version = await store.publishDraft(actor, draft.id, draft.revision);
      const entry = (await store.get(actor, draft.id))!;
      const granted = await store.setOrganizations(actor, draft.id, [scope.organizationId], entry.revision, [target.userId]);
      expect((await store.current(second.scope)).map(item => item.resource.id)).toContain(draft.id);
      expect(await store.visible(scope, version.id)).not.toBeNull();
      expect(await store.visible(second.scope, version.id)).not.toBeNull();
      expect(await store.visible(third.scope, version.id)).toBeNull();
      expect(await store.authorizedVersions(second.scope, [version.id])).toHaveLength(1);
      expect(await store.authorizedVersions(third.scope, [version.id])).toHaveLength(0);
      const orgOnly = await store.setOrganizations(actor, draft.id, [scope.organizationId], granted.revision, []);
      expect(await store.visible(second.scope, version.id)).toBeNull();
      expect(await store.visible(shared, version.id)).not.toBeNull();
      const direct = await store.setOrganizations(actor, draft.id, [], orgOnly.revision, [target.userId]);
      expect(await store.visible(shared, version.id)).not.toBeNull();
      expect(await store.visible(scope, version.id)).toBeNull();
      await store.setOrganizations(actor, draft.id, null, direct.revision);
      expect((await store.get(actor, draft.id))!.userIds).toEqual([target.userId]);
      expect(await store.visible(third.scope, version.id)).not.toBeNull();
    }
  } finally {
    await client.end();
  }
}, 20000);
