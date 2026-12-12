import { roleBindings } from "@mothership/authorization";
import { afterAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { invitation, member, user } from "@mothership/identity/db";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL
  ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
afterAll(() => database?.client.end());
const password = "user management integration password";
const address = () => `managed-${crypto.randomUUID()}@example.test`;
type Invitation = { id: string; token: string; email: string; organizationId: string | null; role: "admin" | "member" | null;
  requiresRegistration: boolean | null; inviterId: string | null; createdAt: string; expiresAt: string; usedAt: string | null; revokedAt: string | null };
type PlatformUser = { id: string; name: string; email: string; platformAdmin: boolean; createdAt: string; updatedAt: string;
  organizations: { id: string; name: string; active: boolean; memberId: string; role: "admin" | "member"; memberActive: boolean }[] };

/** Uses the public HTTP surface for all supported account and membership setup. */
async function fixture() {
  const setup = await enterpriseFixture(database!.db);
  const send = (path: string, body?: unknown, cookie = setup.cookie, method?: string) =>
    setup.request(setup.identity.plugin, path, { body, cookie, method });
  const invite = async (email: string, organizationId?: string, role?: string) => {
    const response = await send("/api/invitations", { email, ...(organizationId ? { organizationId } : {}), ...(role ? { role } : {}) });
    expect(response.status).toBe(200);
    return response.json() as Promise<Invitation>;
  };
  const accept = (token: string, cookie = "", extra: object = { name: "Managed user", password }) =>
    send("/api/invitations/accept", { token, ...extra }, cookie);
  const signIn = async (email: string) => {
    const response = await send("/api/auth/sign-in/email", { email, password }, "");
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  };
  return { ...setup, send, invite, accept, signIn };
}

test.skipIf(!database)("platform user and global invitation administration reject anonymous users and organization roles", async () => {
  const f = await fixture();
  const memberCookie = await f.signInMember();
  const adminEmail = address();
  // The existing tenant invitation endpoint prepares a real organization administrator.
  const orgInvite = await (await f.send(`/api/organizations/${f.scope.organizationId}/invitations`, {
    email: adminEmail, role: "admin",
  })).json() as Invitation;
  expect((await f.accept(orgInvite.token)).status).toBe(200);
  const orgCookie = await f.signIn(adminEmail);
  for (const [cookie, status] of [["", 401], [memberCookie, 403], [orgCookie, 403]] as const) {
    for (const path of ["/api/users", "/api/invitations"]) expect((await f.send(path, undefined, cookie)).status).toBe(status);
    expect((await f.send("/api/invitations", { email: address() }, cookie)).status).toBe(status);
    expect((await f.send(`/api/invitations/${crypto.randomUUID()}`, undefined, cookie, "DELETE")).status).toBe(status);
  }
  expect((await f.send("/api/users")).status).toBe(200);
  expect((await f.send("/api/invitations")).status).toBe(200);
});

test.skipIf(!database)("registration-only signup creates an ordinary account without organization memberships", async () => {
  const f = await fixture();
  const email = address();
  const inv = await f.invite(email.toUpperCase());
  expect(inv).toMatchObject({ email, organizationId: null, role: null, requiresRegistration: true, inviterId: f.actor.userId });
  expect(Date.parse(inv.expiresAt) - Date.parse(inv.createdAt)).toBeGreaterThan(71 * 60 * 60 * 1000);
  expect(Date.parse(inv.expiresAt) - Date.parse(inv.createdAt)).toBeLessThanOrEqual(72 * 60 * 60 * 1000 + 1000);
  expect(await (await f.send("/api/invitations/preview", { token: inv.token }, "")).json()).toEqual({
    email, organization: null, role: null, roleName: null, hasAccount: false, memberStatus: null,
  });
  expect((await f.accept(inv.token, "", {})).status).toBe(400);
  const accepted = await f.accept(inv.token);
  expect(accepted.status).toBe(200);
  const result = await accepted.json() as { id: string };
  expect(Object.keys(result)).toEqual(["id"]);
  const cookie = await f.signIn(email);
  expect(await (await f.send("/api/organizations", undefined, cookie)).json()).toEqual([]);
  expect(await (await f.send("/api/me", undefined, cookie)).json()).toMatchObject({ userId: result.id, platformAdmin: false });
  expect((await database!.db.select().from(member).where(eq(member.userId, result.id)))).toEqual([]);
  expect((await roleBindings(database!.db, "platform", [result.id])).has(result.id)).toBe(false);
  const listed = await (await f.send("/api/users")).json() as PlatformUser[];
  expect(listed.find((row) => row.id === result.id)).toMatchObject({ email, name: "Managed user", platformAdmin: false, organizations: [] });
  expect(Object.keys(listed.find((row) => row.id === result.id)!).sort()).toEqual(["active", "canSuspend", "createdAt", "email", "id", "name", "organizations", "platformAdmin", "role", "roleName", "updatedAt"]);
  const invitations = await (await f.send("/api/invitations")).json() as (Invitation & { organization: null; inviter: { id: string; name: string } })[];
  const saved = invitations.find((row) => row.id === inv.id)!;
  expect(saved).toMatchObject({ email, organization: null, inviter: { id: f.actor.userId, name: "Publisher" } });
  expect(saved.usedAt).not.toBeNull();
  expect(Object.keys(saved).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "inviter", "inviterId", "organization", "organizationId", "requiresRegistration", "revokedAt", "role", "roleName", "usedAt"]);
  expect((await f.accept(inv.token)).status).toBe(409);
});

test.skipIf(!database)("platform user listing preserves all memberships including suspended organizations and members", async () => {
  const f = await fixture();
  const memberCookie = await f.signInMember();
  const current = await (await f.send("/api/me", undefined, memberCookie)).json() as { userId: string; email: string };
  const org = await (await f.send("/api/organizations", { name: "Disabled organization" })).json() as { id: string };
  const inv = await f.invite(current.email, org.id, "admin");
  expect(inv.requiresRegistration).toBe(false);
  const joined = await f.accept(inv.token, memberCookie, {});
  expect(joined.status).toBe(200);
  const joining = await joined.json() as { id: string; userId: string };
  expect(joining.userId).toBe(current.userId);
  expect(joining.id).not.toBe(current.userId);
  expect((await f.send(`/api/organizations/${f.scope.organizationId}/members/${f.scope.memberId}`, { active: false }, undefined, "PATCH")).status).toBe(200);
  expect((await f.send(`/api/organizations/${org.id}`, { active: false }, undefined, "PATCH")).status).toBe(200);
  const list = await (await f.send("/api/users")).json() as PlatformUser[];
  expect(list.find((row) => row.id === current.userId)?.organizations).toEqual(expect.arrayContaining([
    { id: f.scope.organizationId, name: "Enterprise integration", active: true, memberId: f.scope.memberId, role: "member", roleName: "普通成员", memberActive: false },
    { id: org.id, name: "Disabled organization", active: false, memberId: joining.id, role: "admin", roleName: "组织管理员", memberActive: true },
  ]));
  expect(list.find((row) => row.id === f.actor.userId)).toMatchObject({ platformAdmin: true, organizations: [] });
  const saved = (await (await f.send("/api/invitations")).json() as { id: string; organization: unknown }[]).find((row) => row.id === inv.id);
  expect(saved?.organization).toEqual({ id: org.id, name: "Disabled organization", active: false });
});

test.skipIf(!database)("global invitation input enforces optional single organization and tenant-only roles", async () => {
  const f = await fixture();
  for (const body of [
    { email: address(), role: "member" }, { email: address(), role: "admin" },
    { email: address(), organizationId: "invalid" }, { email: address(), organizationId: [f.scope.organizationId] },
    { email: address(), organizationId: f.scope.organizationId, role: "platformAdmin" }, { email: "invalid" },
  ]) expect([400, 422]).toContain((await f.send("/api/invitations", body)).status);
  const inv = await f.invite(address(), f.scope.organizationId);
  expect(inv.role).toBe("member");
  expect((await f.accept(inv.token)).status).toBe(200);
  const registeredEmail = address();
  expect((await f.accept((await f.invite(registeredEmail)).token)).status).toBe(200);
  expect((await f.send("/api/invitations", { email: registeredEmail.toUpperCase() })).status).toBe(409);
  const memberCookie = await f.signInMember();
  const existing = await (await f.send("/api/me", undefined, memberCookie)).json() as { email: string };
  expect((await f.send("/api/invitations", { email: existing.email, organizationId: f.scope.organizationId })).status).toBe(409);
  await f.send(`/api/organizations/${f.scope.organizationId}/members/${f.scope.memberId}`, { active: false }, undefined, "PATCH");
  const suspended = await f.send("/api/invitations", { email: existing.email, organizationId: f.scope.organizationId });
  expect(suspended.status).toBe(409);
  expect((await suspended.json() as { error: string }).error).toContain("恢复");
});

test.skipIf(!database)("pending duplicates are serialized across global and tenant routes and reinvites follow revocation or expiry", async () => {
  const f = await fixture();
  const email = address();
  const simultaneous = await Promise.all([
    f.send("/api/invitations", { email: email.toUpperCase(), organizationId: f.scope.organizationId }),
    f.send(`/api/organizations/${f.scope.organizationId}/invitations`, { email, role: "member" }),
  ]);
  expect(simultaneous.map((row) => row.status).sort()).toEqual([200, 409]);
  const inv = await simultaneous.find((row) => row.ok)!.json() as Invitation;
  expect((await f.send(`/api/invitations/${inv.id}`, undefined, undefined, "DELETE")).status).toBe(200);
  expect((await f.send(`/api/invitations/${inv.id}`, undefined, undefined, "DELETE")).status).toBe(409);
  expect((await f.send("/api/invitations/preview", { token: inv.token }, "")).status).toBe(409);
  const reinvite = await f.invite(email, f.scope.organizationId);
  await database!.db.update(invitation).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitation.id, reinvite.id));
  expect((await f.send(`/api/invitations/${reinvite.id}`, undefined, undefined, "DELETE")).status).toBe(409);
  expect((await f.accept(reinvite.token)).status).toBe(409);
  expect((await f.invite(email, f.scope.organizationId)).id).not.toBe(reinvite.id);
  const noOrg = address();
  const withoutOrg = await Promise.all([f.send("/api/invitations", { email: noOrg }), f.send("/api/invitations", { email: noOrg.toUpperCase() })]);
  expect(withoutOrg.map((row) => row.status).sort()).toEqual([200, 409]);
});

test.skipIf(!database)("concurrent registration-only accepts consume once and failed signup leaves no partial account", async () => {
  const f = await fixture();
  const email = address();
  const inv = await f.invite(email);
  expect((await f.accept(inv.token, "", { name: "   ", password })).status).toBe(400);
  expect(await database!.db.select().from(user).where(eq(user.email, email))).toEqual([]);
  expect((await f.send("/api/invitations/preview", { token: inv.token }, "")).status).toBe(200);
  const responses = await Promise.all([f.accept(inv.token), f.accept(inv.token)]);
  expect(responses.map((row) => row.status).sort()).toEqual([200, 409]);
  expect(await database!.db.select().from(user).where(eq(user.email, email))).toHaveLength(1);
});

test.skipIf(!database)("competing organization and registration-only signup require the resulting account to authenticate", async () => {
  const f = await fixture();
  const email = address();
  const standalone = await f.invite(email);
  const org = await f.invite(email, f.scope.organizationId);
  const results = await Promise.all([f.accept(standalone.token), f.accept(org.token)]);
  expect(results.map((row) => row.status).sort()).toEqual([200, 403]);
  const remaining = results[0]!.ok ? org : standalone;
  expect((await f.accept(remaining.token)).status).toBe(403);
  expect((await f.accept(remaining.token, f.cookie)).status).toBe(403);
  const cookie = await f.signIn(email);
  const consume = await f.accept(remaining.token, cookie, { name: "Wrong replacement", password: "replacement password" });
  expect(consume.status).toBe(200);
  expect((await f.signIn(email)).length).toBeGreaterThan(0);
  expect(await (await f.send("/api/me", undefined, cookie)).json()).toMatchObject({ name: "Managed user", platformAdmin: false });
  const [account] = await database!.db.select().from(user).where(eq(user.email, email));
  expect(await database!.db.select().from(member).where(and(eq(member.userId, account!.id), eq(member.organizationId, f.scope.organizationId)))).toHaveLength(1);
});

test.skipIf(!database)("legacy organization invitations remain scoped and accept with the member record contract", async () => {
  const f = await fixture();
  const email = address();
  const token = crypto.randomUUID();
  const [legacy] = await database!.db.insert(invitation).values({ organizationId: f.scope.organizationId, email, role: "member",
    tokenHash: new Bun.CryptoHasher("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60000) }).returning();
  expect(await (await f.send("/api/invitations/preview", { token }, "")).json()).toEqual({
    email, organization: { id: f.scope.organizationId, name: "Enterprise integration" }, role: "member", roleName: "普通成员", hasAccount: false, memberStatus: null,
  });
  const records = await (await f.send("/api/invitations")).json() as (Invitation & { inviter: unknown })[];
  expect(records.find((row) => row.id === legacy!.id)).toMatchObject({ inviterId: null, inviter: null, requiresRegistration: null });
  const accepted = await f.accept(token);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toMatchObject({ organizationId: f.scope.organizationId, role: "member", active: true });
  const inactiveInvite = await f.invite(address(), f.scope.organizationId);
  expect((await f.send(`/api/organizations/${f.scope.organizationId}`, { active: false }, undefined, "PATCH")).status).toBe(200);
  expect((await f.accept(inactiveInvite.token)).status).toBe(409);
  expect((await f.send("/api/invitations/preview", { token: inactiveInvite.token }, "")).status).toBe(409);
  expect((await f.send("/api/invitations", { email: address(), organizationId: f.scope.organizationId })).status).toBe(409);
});

test.skipIf(!database)("platform administrators can revoke pending invitations after their organization is suspended", async () => {
  const f = await fixture();
  const global = await f.invite(address(), f.scope.organizationId);
  const tenant = await f.invite(address(), f.scope.organizationId);
  expect((await f.send(`/api/organizations/${f.scope.organizationId}`, { active: false }, undefined, "PATCH")).status).toBe(200);
  for (const path of [`/api/invitations/${global.id}`,
    `/api/organizations/${f.scope.organizationId}/invitations/${tenant.id}`]) {
    const revoked = await f.send(path, undefined, undefined, "DELETE");
    expect(revoked.status).toBe(200);
    expect((await revoked.json() as Invitation).revokedAt).not.toBeNull();
    expect((await f.send(path, undefined, undefined, "DELETE")).status).toBe(409);
  }
  expect((await f.accept(global.token)).status).toBe(409);
  expect((await f.accept(tenant.token)).status).toBe(409);
});
