import { afterAll, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { can, roleBindings, roleCatalog, syncAuthorization } from "@mothership/authorization";
import { memberRole, role } from "@mothership/authorization/db";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : null;
afterAll(() => database?.client.end());

const organization = (key: string, name: string, keys: string[]) => ({
  key, name, scope: "organization", permissions: keys.map(key => ({ key, scope: "organization" })),
});
const defaults = [
  { key: "platform_admin", name: "系统管理员", scope: "platform", permissions: [{ key: "*", scope: "all" }] },
  organization("admin", "组织管理员", ["*"]),
  organization("member", "成员", ["model.use"]),
];
const auditor = organization("auditor", "只读审计员", ["member.read", "workspace.read"]);
const roles = [
  ...defaults,
  auditor,
  organization("remover", "成员移出", ["member.read", "member.remove"]),
  organization("inviter", "邀请人", ["invitation.create", "model.use", "member.read", "workspace.read"]),
  organization("limited", "权限受限", ["member.read", "member.assign", "invitation.create"]),
  { key: "editor", name: "授权编辑", scope: "platform", permissions: [{ key: "skill.grant", scope: "all" }] },
];

/** Each suite owns its catalog. No deployment or binding changes leak into other integration tests. */
async function fixture() {
  const isolated = await temporaryDatabase(url!, database!.client);
  const { db } = isolated;
  await syncAuthorization(db, { roles });
  const f = await enterpriseFixture(db);
  const cookie = await f.signInMember();
  const org = "/api/organizations/" + f.scope.organizationId;
  const as = (auth: string, path: string, body?: unknown, method?: string) =>
    f.request(f.identity.plugin, path, { cookie: auth, body, method });
  const assign = (role: string, auth = f.cookie) => as(auth, org + "/members/" + f.scope.memberId, { role }, "PATCH");
  return { ...f, db, org, as, assign, memberCookie: cookie, [Symbol.asyncDispose]: () => isolated[Symbol.asyncDispose]() };
}

test.skipIf(!database)("custom roles control capabilities, organization access and invitation options on the existing session", async () => {
  await using f = await fixture();
  const { memberCookie, org, as } = f;
  expect((await f.assign("auditor")).status).toBe(200);
  const [entry] = await (await as(memberCookie, "/api/organizations")).json();
  expect(entry).toMatchObject({ role: "auditor", roleName: "只读审计员", memberId: f.scope.memberId,
    inviteRoles: [], assignableRoles: [], permissions: { "member.read": "organization" } });
  expect((await as(memberCookie, org + "/members")).status).toBe(200);
  expect((await as(memberCookie, org + "/invitations")).status).toBe(403);
  expect((await f.assign("admin", memberCookie)).status).toBe(403);
  const other = await (await as(f.cookie, "/api/organizations", { name: "B" })).json();
  expect((await as(memberCookie, "/api/organizations/" + other.id + "/members")).status).toBe(404);
  const invitation = await (await as(f.cookie, "/api/invitations", { email: f.subscriber, role: "member", organizationId: other.id })).json();
  expect((await as(memberCookie, "/api/invitations/accept", { token: invitation.token })).status).toBe(200);
  expect((await as(memberCookie, "/api/organizations/" + other.id + "/members")).status).toBe(403);

  expect((await f.assign("inviter")).status).toBe(200);
  const entries = await (await as(memberCookie, "/api/organizations")).json();
  expect(entries.find((row: { id: string }) => row.id === f.scope.organizationId).inviteRoles).toEqual([{ key: "member", name: "成员" }]);
  const invite = (role: string) => as(memberCookie, org + "/invitations", { role, email: crypto.randomUUID() + "@example.test" });
  expect((await invite("auditor")).status).toBe(403);
  expect((await invite("member")).status).toBe(200);
  expect((await f.assign("limited")).status).toBe(200);
  expect((await invite("member")).status).toBe(403);
  expect((await f.assign("auditor", memberCookie)).status).toBe(403);
  expect((await f.assign("platform_admin", memberCookie)).status).toBe(403);
  expect((await as(memberCookie, org + "/members/" + f.scope.memberId, { active: false }, "PATCH")).status).toBe(403);
});

test.skipIf(!database)("deployment protects pending invitations and bindings, preserves IDs, rolls back interrupted sync and revokes removed grants", async () => {
  await using f = await fixture();
  const pending = await f.as(f.cookie, f.org + "/invitations", { email: "pending@example.test", role: "auditor" });
  expect(pending.status).toBe(200);
  const [before] = await f.db.select().from(role).where(eq(role.key, "auditor"));
  const without = roles.filter(entry => entry.key !== "auditor");
  await expect(syncAuthorization(f.db, { roles: without })).rejects.toThrow("Role in use");
  await expect(syncAuthorization(f.db, { roles: [...without, { ...auditor, scope: "platform" }] })).rejects.toThrow("Role in use");
  const invitation = await pending.json();
  expect((await f.as(f.cookie, f.org + "/invitations/" + invitation.id, undefined, "DELETE")).status).toBe(200);
  expect((await f.assign("auditor")).status).toBe(200);
  await syncAuthorization(f.db, { roles });
  await expect(syncAuthorization(f.db, { roles: without })).rejects.toThrow("Role in use");
  await expect(syncAuthorization(f.db, { roles: [...without, organization("auditor", "测试", ["missing.*"])] })).rejects.toThrow();
  const next = { roles: [...without, organization("auditor", "仅工作台", ["workspace.read"])] };
  // Force a database failure after the role rename and mapping deletion.
  await f.db.execute(sql`alter table role_permissions add constraint test_abort_sync check (false) not valid`);
  await expect(syncAuthorization(f.db, next)).rejects.toThrow();
  await f.db.execute(sql`alter table role_permissions drop constraint test_abort_sync`);
  expect((await roleCatalog(f.db)).find(row => row.key === "auditor")?.name).toBe("只读审计员");
  const read = () => f.as(f.memberCookie, f.org + "/members");
  expect((await read()).status).toBe(200);
  await syncAuthorization(f.db, next);
  expect((await read()).status).toBe(403);
  const [after] = await f.db.select().from(role).where(eq(role.key, "auditor"));
  expect(after.id).toBe(before.id);
  expect(after.name).toBe("仅工作台");
});

test.skipIf(!database)("multiple bindings union actions while racing single-role updates leave exactly one binding", async () => {
  await using f = await fixture();
  const [extra] = await f.db.select().from(role).where(eq(role.key, "auditor"));
  await f.db.insert(memberRole).values({ roleId: extra.id, memberId: f.scope.memberId });
  const member = await f.identity.activeMember(f.scope.organizationId, f.scope.memberId);
  expect(can(member, "member.read")).toBe(true);
  expect(can(member, "model.use")).toBe(true);
  const updates = await Promise.all([f.assign("member"), f.assign("auditor")]);
  expect(updates.map(response => response.status)).toEqual([200, 200]);
  const bindings = await roleBindings(f.db, "organization", [f.scope.memberId]);
  expect(bindings.get(f.scope.memberId)).toHaveLength(1);
  const wrong = await f.db.select().from(memberRole).innerJoin(role, eq(role.id, memberRole.roleId))
    .where(and(eq(memberRole.memberId, f.scope.memberId), eq(role.scope, "platform")));
  expect(wrong).toEqual([]);
});

test.skipIf(!database)("platform roles restrict grant lookup independently of full account management and protect the last admin", async () => {
  await using f = await fixture();
  const userId = (await f.identity.activeMember(f.scope.organizationId, f.scope.memberId))!.userId;
  const change = (id: string, role: string | null, auth = f.cookie) => f.as(auth, "/api/users/" + id, { role }, "PATCH");
  expect((await change(f.actor.userId, null)).status).toBe(409);
  expect((await change(userId, "admin")).status).toBe(403);
  const lookup = () => f.as(f.memberCookie, "/api/grant-subjects");
  expect((await lookup()).status).toBe(403);
  expect((await change(userId, "editor")).status).toBe(200);
  expect((await f.as(f.memberCookie, "/api/users")).status).toBe(403);
  expect((await change(userId, "platform_admin", f.memberCookie)).status).toBe(403);
  const result = await (await lookup()).json();
  expect(Object.keys(result.users[0]).sort()).toEqual(["active", "email", "id", "name"]);
  expect(result.organizations).toHaveLength(1);
  expect((await change(userId, null)).status).toBe(200);
  expect((await lookup()).status).toBe(403);
});

test.skipIf(!database)("workbench locks recheck action grants for the same live session and membership generation", async () => {
  await using f = await fixture();
  await syncAuthorization(f.db);
  const current = await f.identity.actorSession(new Headers({ cookie: f.memberCookie }));
  const member = await f.identity.activeMember(f.scope.organizationId, f.scope.memberId);
  const binding = { ...f.scope, userId: current!.actor.userId, membershipGeneration: member!.generation };
  const check = () => f.db.transaction(async tx => [
    await f.identity.lockActiveWorkbenchMember(tx, binding, "workbench.manage"),
    !!await f.identity.lockWorkbenchMemberSession(tx, current!.anchor, binding, "workbench.manage"),
  ]);
  expect(await check()).toEqual([true, true]);
  await syncAuthorization(f.db, { roles });
  expect(await check()).toEqual([false, false]);
  expect(await f.identity.activeMember(binding.organizationId, binding.memberId)).toMatchObject({ generation: binding.membershipGeneration });
});

test.skipIf(!database)("member removal without workspace.delete can retain but cannot erase a workspace", async () => {
  await using f = await fixture();
  expect((await f.assign("remover")).status).toBe(200);
  const members = await (await f.as(f.memberCookie, f.org + "/members")).json();
  const { generation } = members.find((row: { id: string }) => row.id === f.scope.memberId);
  const remove = (workspace: string) => f.as(f.memberCookie, f.org + "/members/" + f.scope.memberId, { generation, workspace }, "DELETE");
  expect((await remove("delete")).status).toBe(403);
  expect((await remove("retain")).status).toBe(200);
});
