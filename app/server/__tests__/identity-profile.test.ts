import { afterAll, expect, test } from "bun:test";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL
  ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("members rename their own account across sessions without changing identity or access", async () => {
  if (!database) return;
  const { identity, request, cookie, signInMember, scope } = await enterpriseFixture(database.db);
  const memberCookie = await signInMember();
  const otherSession = await signInMember();
  const me = async (session: string) => (await request(identity.plugin, "/api/me", { cookie: session })).json() as Promise<{
    userId: string; email: string; name: string; platformAdmin: boolean;
  }>;
  const before = await me(memberCookie);
  const admin = await me(cookie);
  const rename = (name: string, session?: string) => request(identity.plugin, "/api/me", {
    cookie: session, method: "PATCH", body: { name },
  });
  expect((await rename("Unauthorized")).status).toBe(401);
  expect((await rename("  新的姓名  ", memberCookie)).status).toBe(200);
  expect(await me(memberCookie)).toEqual({ ...before, name: "新的姓名" });
  expect(await me(otherSession)).toEqual({ ...before, name: "新的姓名" });
  expect(await me(cookie)).toEqual(admin);
  const members = await (await request(identity.plugin, `/api/organizations/${scope.organizationId}/members`, { cookie })).json() as {
    id: string; name: string; role: string; active: boolean;
  }[];
  expect(members.find((member) => member.id === scope.memberId)).toMatchObject({ name: "新的姓名", role: "member", active: true });
  for (const invalid of ["", "   ", "n".repeat(121)]) {
    const response = await rename(invalid, memberCookie);
    expect(response.status).toBeGreaterThanOrEqual(400);
  }
  expect(await me(memberCookie)).toEqual({ ...before, name: "新的姓名" });
});
