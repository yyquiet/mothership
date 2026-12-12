import { afterAll, expect, test } from "bun:test";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL
  ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("existing members cannot be invited again, including suspended members", async () => {
  if (!database) return;
  const { identity, request, cookie, scope } = await enterpriseFixture(database.db);
  const base = `/api/organizations/${scope.organizationId}`;
  const [member] = await (await request(identity.plugin, base + "/members", { cookie })).json() as { email: string }[];
  const before = await (await request(identity.plugin, base + "/invitations", { cookie })).json() as unknown[];
  const inviteAgain = () => request(identity.plugin, base + "/invitations", {
    cookie, body: { email: member!.email.toUpperCase(), role: "admin" },
  });
  const active = await inviteAgain();
  expect(active.status).toBe(409);
  expect((await active.json() as { error: string }).error).toContain("已在当前组织");
  expect((await request(identity.plugin, base + `/members/${scope.memberId}`, {
    cookie, method: "PATCH", body: { active: false },
  })).status).toBe(200);
  const suspended = await inviteAgain();
  expect(suspended.status).toBe(409);
  expect((await suspended.json() as { error: string }).error).toContain("恢复");
  const after = await (await request(identity.plugin, base + "/invitations", { cookie })).json() as unknown[];
  expect(after).toHaveLength(before.length);
  const [unchanged] = await (await request(identity.plugin, base + "/members", { cookie })).json() as { role: string; active: boolean }[];
  expect(unchanged).toMatchObject({ role: "member", active: false });
});

test.skipIf(!database)("valid invitation previews select account creation or sign-in without granting membership", async () => {
  if (!database) return;
  const { identity, request, cookie, signInMember, scope } = await enterpriseFixture(database.db);
  const memberCookie = await signInMember();
  const { email } = await (await request(identity.plugin, "/api/me", { cookie: memberCookie })).json() as { email: string };
  const org = await (await request(identity.plugin, "/api/organizations", {
    cookie, body: { name: "Invited organization" },
  })).json() as { id: string };
  const base = `/api/organizations/${org.id}`;
  const invite = async (email: string) => {
    const response = await request(identity.plugin, base + "/invitations", { cookie, body: { email, role: "member" } });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ id: string; token: string }>;
  };
  const preview = (token: string) => request(identity.plugin, "/api/invitations/preview", { body: { token } });
  const existing = await invite(email);
  const existingPreview = await preview(existing.token);
  expect(existingPreview.status).toBe(200);
  expect(await existingPreview.json()).toEqual({
    email, organization: { id: org.id, name: "Invited organization" }, role: "member", roleName: "普通成员", hasAccount: true, memberStatus: null,
  });
  for (const current of [undefined, cookie]) {
    expect((await request(identity.plugin, "/api/invitations/accept", {
      cookie: current, body: { token: existing.token, name: "Replacement", password: "replacement password" },
    })).status).toBe(403);
  }
  expect(await (await request(identity.plugin, base + "/members", { cookie })).json()).toEqual([]);
  expect((await request(identity.plugin, "/api/invitations/accept", {
    cookie: memberCookie, body: { token: existing.token },
  })).status).toBe(200);
  expect((await preview(existing.token)).status).toBe(409);
  expect((await request(identity.plugin, `/api/organizations/${scope.organizationId}/members`, { cookie: memberCookie })).status).toBe(403);

  const newEmail = `new-invite-${crypto.randomUUID()}@example.test`;
  const fresh = await invite(newEmail);
  expect(await (await preview(fresh.token)).json()).toMatchObject({ email: newEmail, hasAccount: false, memberStatus: null });
  expect((await request(identity.plugin, "/api/invitations/accept", { body: { token: fresh.token } })).status).toBe(400);
  expect((await preview(fresh.token)).status).toBe(200);
  expect((await preview("incorrect-token")).status).toBe(404);
  expect((await request(identity.plugin, base + `/invitations/${fresh.id}`, { cookie, method: "DELETE" })).status).toBe(200);
  expect((await preview(fresh.token)).status).toBe(409);
  const pending = await invite(`suspended-${crypto.randomUUID()}@example.test`);
  expect((await request(identity.plugin, base, { cookie, method: "PATCH", body: { active: false } })).status).toBe(200);
  expect((await preview(pending.token)).status).toBe(409);
});
