import { afterAll, expect, test } from "bun:test";
import { createIdentityModule, type Actor } from "@mothership/identity";
import { createPublications } from "@mothership/publications";
import { openDatabase } from "../db/database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("resource versions stay immutable and reject cross-tenant audiences and withdrawn versions", async () => {
  if (!database) return;
  const { db } = database;
  const identity = createIdentityModule({ db, baseURL: "http://localhost", secret: "local-publication-test-secret" });
  const email = `pub-${crypto.randomUUID()}@example.test`;
  const userId = await identity.bootstrapAdmin({ email, name: "Publisher", password: "publication password" });
  const actor: Actor = { userId, email, platformAdmin: true };
  const send = (path: string, body: unknown, cookie?: string) => identity.plugin.handle(new Request(`http://localhost${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Origin: "http://localhost", "X-Forwarded-For": "192.0.2.4", ...(cookie ? { Cookie: cookie } : {}) },
  }));
  const login = await send("/api/auth/sign-in/email", { email, password: "publication password" });
  const cookie = login.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ");
  const first = await (await send("/api/organizations", { name: "Publication A" }, cookie)).json() as { id: string };
  const second = await (await send("/api/organizations", { name: "Publication B" }, cookie)).json() as { id: string };
  const invite = await (await send(`/api/organizations/${first.id}/invitations`, {
    email: `subscriber-${crypto.randomUUID()}@example.test`, role: "member",
  }, cookie)).json() as { token: string };
  const member = await (await send("/api/invitations/accept", {
    token: invite.token, name: "Subscriber", password: "subscription password",
  })).json() as { id: string };
  const store = createPublications<{ text: string }>({ db, identity, kind: "skill" });
  const scope = { organizationId: first.id, memberId: member.id };
  const resource = await store.create(actor, first.id, { key: "guidelines", name: "Guidelines", audience: null, definition: { text: "first" } });
  const initial = resource.versions[0]!;
  await expect(store.publish(actor, second.id, resource.id, { text: "wrong tenant" })).rejects.toThrow("Resource not found");
  await expect(store.setAudience(actor, first.id, resource.id, [crypto.randomUUID()])).rejects.toThrow("Audience");
  const next = await store.publish(actor, first.id, resource.id, { text: "updated" });
  expect((await store.current(scope))[0]?.version.id).toBe(next.id);
  expect((await store.visible(scope, initial.id))?.version.definition.text).toBe("first");
  await store.setAudience(actor, first.id, resource.id, []);
  expect(await store.visible(scope, initial.id)).toBeNull();
  await store.setAudience(actor, first.id, resource.id, [member.id]);
  await store.withdraw(actor, first.id, resource.id, next.id);
  expect(await store.current(scope)).toEqual([]);
  expect((await store.visible(scope, initial.id))?.version.definition.text).toBe("first");
  expect(await store.visible(scope, next.id)).toBeNull();

  await store.setAudience(actor, first.id, resource.id, []);
  expect(await store.restore(actor, first.id, resource.id, next.id)).toEqual(next);
  expect(await store.current(scope)).toEqual([]);
  expect(await store.visible(scope, next.id)).toBeNull();
  await store.setAudience(actor, first.id, resource.id, [member.id]);
  expect((await store.current(scope))[0]?.version.id).toBe(next.id);
});
