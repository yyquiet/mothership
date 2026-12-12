import { roleBindings, setMemberRole } from "@mothership/authorization";
import { afterAll, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { invitation, member, session, user } from "@mothership/identity/db";
import { gatewayAccount } from "../../../packages/models/db/schema";
import { sandbox } from "@mothership/sandboxes/db";
import { planMemberWorkspaces } from "@mothership/sandboxes";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : null;
afterAll(() => database?.client.end());

/** Isolates global administrator protection from other integration fixtures. */
async function fixture(lifecycle = planMemberWorkspaces) {
  const isolated = await temporaryDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL!, database!.client);
  const f = await enterpriseFixture(isolated.db, lifecycle);
  const cookie = await f.signInMember();
  const [membership] = await isolated.db.select().from(member).where(eq(member.id, f.scope.memberId));
  const send = (id: string, active: unknown, auth = f.cookie) => f.request(f.identity.plugin, `/api/users/${id}`, {
    method: "PATCH", cookie: auth, body: { active },
  });
  return { ...f, db: isolated.db, userId: membership!.userId, memberCookie: cookie, send,
    [Symbol.asyncDispose]: () => isolated[Symbol.asyncDispose]() };
}

// A missing route or a tenant-level authorization check must fail these public HTTP contracts.
test.skipIf(!database)("account status is platform-admin only and protects the current administrator", async () => {
  await using f = await fixture();
  expect((await f.send(f.userId, false, "")).status).toBe(401);
  expect((await f.send(f.userId, false, f.memberCookie)).status).toBe(403);
  expect((await f.send(f.actor.userId, false)).status).toBe(409);
  expect((await f.send(crypto.randomUUID(), false)).status).toBe(404);
  expect((await f.send(f.userId, "false")).status).toBe(422);
  expect((await f.send("invalid", false)).status).toBe(422);
  const users = await (await f.request(f.identity.plugin, "/api/users", { cookie: f.cookie })).json();
  expect(users.find((row: { id: string }) => row.id === f.userId)).toMatchObject({ active: true, canSuspend: true });
  expect(users.find((row: { id: string }) => row.id === f.actor.userId)).toMatchObject({ active: true, canSuspend: false });
});

// Omitting any runtime account predicate, session revocation, or lifecycle intent breaks this test.
test.skipIf(!database)("suspension blocks all runtime paths, revokes sessions, and preserves membership, budget and workspace data on restore", async () => {
  await using f = await fixture();
  const secondCookie = await f.signInMember();
  const me = await (await f.request(f.identity.plugin, "/api/me", { cookie: f.memberCookie })).json();
  const organization = await (await f.request(f.identity.plugin, "/api/organizations", { cookie: f.cookie, body: { name: "Other organization" } })).json();
  const invitation = await (await f.request(f.identity.plugin, "/api/invitations", { cookie: f.cookie,
    body: { email: me.email, organizationId: organization.id, role: "member" } })).json();
  const joined = await (await f.request(f.identity.plugin, "/api/invitations/accept", { cookie: f.memberCookie, body: { token: invitation.token } })).json();
  expect((await f.request(f.identity.plugin, `/api/organizations/${organization.id}/members/${joined.id}`, {
    cookie: f.cookie, method: "PATCH", body: { active: false },
  })).status).toBe(200);
  const memberships = await f.db.select().from(member).where(eq(member.userId, f.userId));
  const workspaces = await f.db.insert(sandbox).values(memberships.map((m) => ({
    organizationId: m.organizationId, memberId: m.id, image: "trusted", persistent: true, state: "ready" as const,
    instanceId: crypto.randomUUID(), nodeTarget: "/workspace/" + m.id,
  }))).returning();
  const [budget] = await f.db.insert(gatewayAccount).values({ accountId: f.userId, paused: true, budget: "42", periodStart: new Date() }).returning();
  expect(await f.identity.activeMember(f.scope.organizationId, f.scope.memberId)).not.toBeNull();
  expect((await f.send(f.userId, false)).status).toBe(200);
  expect((await f.send(f.userId, false)).status).toBe(200);
  expect((await f.request(f.identity.plugin, "/api/invitations", { cookie: f.cookie,
    body: { email: me.email, organizationId: f.scope.organizationId, role: "member" } })).status).toBe(409);
  expect(await f.db.select().from(member).where(eq(member.userId, f.userId))).toEqual(memberships);
  expect(await f.db.select().from(session).where(eq(session.userId, f.userId))).toEqual([]);
  for (const cookie of [f.memberCookie, secondCookie]) {
    expect((await f.request(f.identity.plugin, "/api/me", { cookie })).status).toBe(401);
    expect(await (await f.request(f.identity.plugin, "/api/auth/get-session", { cookie })).json()).toBeNull();
  }
  const login = await f.request(f.identity.plugin, "/api/auth/sign-in/email", { body: { email: me.email, password: "unique integration password" } });
  expect(login.status).toBe(401);
  expect(await login.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
  expect(await f.identity.activeMember(f.scope.organizationId, f.scope.memberId)).toBeNull();
  expect(await f.identity.membership(f.scope.organizationId, f.userId)).toBeNull();
  expect(await f.identity.directory.member(f.scope)).toBeNull();
  expect(await f.identity.workspaceMember(f.scope.organizationId, f.scope.memberId)).toMatchObject({ active: false, accountActive: false });
  for (const workspace of workspaces) {
    expect((await f.db.select().from(sandbox).where(eq(sandbox.id, workspace.id)))[0]).toMatchObject({
      nodeTarget: workspace.nodeTarget, instanceId: workspace.instanceId, persistent: true, operation: "stop",
    });
  }
  expect((await f.send(f.userId, true)).status).toBe(200);
  expect((await f.request(f.identity.plugin, "/api/me", { cookie: secondCookie })).status).toBe(401);
  const fresh = await f.signInMember();
  expect((await f.request(f.identity.plugin, "/api/me", { cookie: fresh })).status).toBe(200);
  expect(await f.identity.activeMember(f.scope.organizationId, f.scope.memberId)).not.toBeNull();
  expect(await f.identity.activeMember(organization.id, joined.id)).toBeNull();
  expect(await f.db.select().from(member).where(eq(member.userId, f.userId))).toEqual(memberships);
  expect((await f.db.select().from(gatewayAccount).where(eq(gatewayAccount.id, budget!.id)))[0]).toEqual(budget!);
  expect((await f.db.select().from(sandbox)).every((row) => row.operation === "stop")).toBe(true);
});

// Actor verification must consult account state even when a valid session survived outside the API.
test.skipIf(!database)("an inactive account with a surviving session cannot authenticate or change its password", async () => {
  await using f = await fixture();
  await f.db.update(user).set({ active: false }).where(eq(user.id, f.userId));
  expect((await f.request(f.identity.plugin, "/api/me", { cookie: f.memberCookie })).status).toBe(401);
  expect(await f.identity.actor(new Headers({ cookie: f.memberCookie }))).toBeNull();
  expect(await (await f.request(f.identity.plugin, "/api/auth/get-session", { cookie: f.memberCookie })).json()).toBeNull();
  expect((await f.request(f.identity.plugin, "/api/auth/change-password", { cookie: f.memberCookie,
    body: { currentPassword: "unique integration password", newPassword: "replacement integration password" } })).status).toBe(401);
  expect((await f.send(f.userId, true)).status).toBe(200);
  expect((await f.request(f.identity.plugin, "/api/me", { cookie: f.memberCookie })).status).toBe(401);
});

// Concurrent administrators must not both authorize from stale sessions and suspend one another.
test.skipIf(!database)("concurrent administrator suspensions retain an active platform administrator", async () => {
  await using f = await fixture();
  const email = `second-admin-${crypto.randomUUID()}@example.test`;
  const password = "second administrator password";
  const id = await f.identity.bootstrapAdmin({ email, name: "Second administrator", password });
  const signIn = await f.request(f.identity.plugin, "/api/auth/sign-in/email", { body: { email, password } });
  const cookie = signIn.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  const results = await Promise.all([f.send(id, false), f.send(f.actor.userId, false, cookie)]);
  expect(results.map((row) => row.status).sort()).toEqual([200, 401]);
  const active = await f.db.select({ id: user.id }).from(user).where(eq(user.active, true));
  const bindings = await roleBindings(f.db, "platform", active.map(account => account.id));
  expect([...bindings.values()].filter(keys => keys.includes("platform_admin"))).toHaveLength(1);
});

// Session creation after revocation would make a racing login cookie work again after restore.
test.skipIf(!database)("a sign-in racing suspension leaves no session that can revive on restore", async () => {
  await using f = await fixture();
  const me = await (await f.request(f.identity.plugin, "/api/me", { cookie: f.memberCookie })).json();
  const [login, suspension] = await Promise.all([
    f.request(f.identity.plugin, "/api/auth/sign-in/email", { body: { email: me.email, password: "unique integration password" } }),
    f.send(f.userId, false),
  ]);
  expect([200, 401]).toContain(login.status);
  expect(suspension.status).toBe(200);
  expect(await f.db.select().from(session).where(eq(session.userId, f.userId))).toEqual([]);
  expect((await f.send(f.userId, true)).status).toBe(200);
  const cookie = login.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  if (cookie) expect((await f.request(f.identity.plugin, "/api/me", { cookie })).status).toBe(401);
});

// Workspace planning and account/session writes must commit together or all roll back.
test.skipIf(!database)("failed workspace suspension rolls back account status and session revocation", async () => {
  await using f = await fixture(async (...args) => { await planMemberWorkspaces(...args); throw new Error("Workspace storage unavailable"); });
  const [workspace] = await f.db.insert(sandbox).values({ organizationId: f.scope.organizationId,
    memberId: f.scope.memberId, image: "trusted", persistent: true }).returning();
  expect((await f.send(f.userId, false)).status).toBe(500);
  expect((await f.db.select().from(user).where(eq(user.id, f.userId)))[0]!.active).toBe(true);
  expect((await f.request(f.identity.plugin, "/api/me", { cookie: f.memberCookie })).status).toBe(200);
  expect((await f.db.select().from(sandbox).where(eq(sandbox.id, workspace!.id)))[0]!.operation).toBeNull();
});

// A suspended account is excluded from the enabled-admin count, so mutation must consider who survives.
for (const action of ["demote", "disable", "remove"] as const) {
  test.skipIf(!database)(`organization administrators can ${action} a suspended administrator while retaining the sole enabled administrator`, async () => {
    await using f = await fixture();
    const email = `org-admin-${crypto.randomUUID()}@example.test`;
    const password = "organization administrator password";
    const invitation = await (await f.request(f.identity.plugin, "/api/invitations", { cookie: f.cookie,
      body: { email, organizationId: f.scope.organizationId, role: "admin" } })).json();
    const accepted = await f.request(f.identity.plugin, "/api/invitations/accept", {
      body: { token: invitation.token, name: "Enabled administrator", password },
    });
    expect(accepted.status).toBe(200);
    const enabled = await accepted.json() as { id: string; generation: string };
    const login = await f.request(f.identity.plugin, "/api/auth/sign-in/email", { body: { email, password } });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
    const base = `/api/organizations/${f.scope.organizationId}/members/`;
    expect((await f.request(f.identity.plugin, base + f.scope.memberId, {
      cookie: f.cookie, method: "PATCH", body: { role: "admin" },
    })).status).toBe(200);
    const [suspended] = await f.db.select().from(member).where(eq(member.id, f.scope.memberId));
    expect((await f.send(f.userId, false)).status).toBe(200);
    const change = (id: string, generation: string) => f.request(f.identity.plugin, base + id, {
      cookie, method: action === "remove" ? "DELETE" : "PATCH",
      body: action === "remove" ? { generation, workspace: "retain" } : action === "demote" ? { role: "member" } : { active: false },
    });
    expect((await change(enabled.id, enabled.generation)).status).toBe(409);
    const response = await change(f.scope.memberId, suspended!.generation);
    expect(response.status).toBe(200);
    const result = await response.json();
    if (action === "demote") expect(result).toMatchObject({ role: "member", active: true, removedAt: null });
    else if (action === "disable") expect(result).toMatchObject({ role: "admin", active: false, removedAt: null });
    else { expect(result.active).toBe(false); expect(result.removedAt).not.toBeNull(); }
    expect(await f.identity.activeMember(f.scope.organizationId, enabled.id)).not.toBeNull();
  });
}

// Account status locks must serialize sessions without blocking inviter foreign-key checks behind an organization lock.
test.skipIf(!database)("suspending an administrator completes alongside an invitation already holding their organization lock", async () => {
  await using f = await fixture();
  const [administrator] = await f.db.insert(member).values({
    organizationId: f.scope.organizationId, userId: f.actor.userId,
  }).returning();
  await setMemberRole(f.db, administrator!.id, "admin");
  const email = `suspending-admin-${crypto.randomUUID()}@example.test`;
  const password = "other platform administrator password";
  await f.identity.bootstrapAdmin({ email, name: "Other platform administrator", password });
  const login = await f.request(f.identity.plugin, "/api/auth/sign-in/email", { body: { email, password } });
  expect(login.status).toBe(200);
  const cookie = login.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  const invitedEmail = `concurrent-invite-${crypto.randomUUID()}@example.test`;
  const locked = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const blocker = f.db.transaction(async (connection) => {
    await connection.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'mothership.identity.email:' + invitedEmail}, 0))`);
    locked.resolve();
    await release.promise;
  });
  let inviting: Promise<Response> | undefined, suspending: Promise<Response> | undefined;
  // Observe real PostgreSQL waiters so the HTTP requests reach the conflicting locks in order.
  const waitForBlocked = async (pattern: string) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const [row] = await f.db.$client<{ waiting: boolean }[]>`select exists (
        select 1 from pg_stat_activity where datname = current_database()
          and wait_event_type = 'Lock' and query like ${pattern}
      ) as waiting`;
      if (row!.waiting) return;
      await Bun.sleep(5);
    }
    throw new Error("Expected identity request did not enter the PostgreSQL lock queue");
  };
  try {
    await locked.promise;
    inviting = f.request(f.identity.plugin, "/api/invitations", {
      cookie: f.cookie, body: { email: invitedEmail, organizationId: f.scope.organizationId },
    });
    await waitForBlocked("%pg_advisory_xact_lock(hashtextextended%");
    suspending = f.send(f.actor.userId, false, cookie);
    await waitForBlocked('%from "organizations"%for update%');
    release.resolve();
    const [invited, suspended] = await Promise.all([inviting, suspending, blocker]);
    expect([invited.status, suspended.status]).toEqual([200, 200]);
  } finally {
    release.resolve();
    await Promise.allSettled([blocker, inviting, suspending]);
  }
  expect((await f.db.select().from(user).where(eq(user.id, f.actor.userId)))[0]!.active).toBe(false);
  expect(await f.db.select().from(session).where(eq(session.userId, f.actor.userId))).toEqual([]);
  expect(await f.db.select().from(invitation).where(eq(invitation.email, invitedEmail))).toHaveLength(1);
  expect((await f.db.select().from(member).where(eq(member.id, administrator!.id)))[0]).toMatchObject({ active: true });
  expect((await roleBindings(f.db, "organization", [administrator!.id])).get(administrator!.id)).toEqual(["admin"]);
});
