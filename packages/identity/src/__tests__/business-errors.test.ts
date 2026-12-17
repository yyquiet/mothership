import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { syncAuthorization, syncDirectorySources } from "@mothership/authorization";
import { invitation, member, organization, user } from "../../db/schema";
import { accountSessionLimit, directorySnapshotBytes } from "../../limits";
import { createIdentityModule, identityErrorCodes } from "../index";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const baseURL = "http://localhost";
const secret = "fixture-only-local-business-errors-identity";
const password = "fixture-password";
const email = "private-invitee@example.test";
type Code = typeof identityErrorCodes[number] | "PERMISSION_DENIED" | "UNAUTHENTICATED";

/** Inspect the module boundary before application wrapping. No source data belongs in an error. */
async function failure(response: Response, status: number, code: Code, params?: object) {
  expect(response.status).toBe(status);
  const body = await response.json();
  expect(body).toEqual({ error: expect.any(String), code, ...(params ? { params } : {}) });
  expect(body.error).not.toMatch(/example\.test|fixture-password|private-|secret-marker/);
}

describe.skipIf(!url)("public identity reasons with isolated PostgreSQL", () => {
  const database = "identity_errors_" + crypto.randomUUID().replaceAll("-", "");
  let admin: SQL, sql: SQL, db: PostgresJsDatabase, identity: ReturnType<typeof createIdentityModule>;
  let rootId: string, cookie: string, org: string, other: string;
  let ip = 0;
  const request = (path: string, body?: object, login = "", method = body ? "POST" : "GET") =>
    identity.plugin.handle(new Request(baseURL + path, { method, body: JSON.stringify(body), headers: {
      "Content-Type": "application/json", Origin: baseURL, Cookie: login, "X-Forwarded-For": "192.0.2." + ++ip,
    } }));
  const signIn = async (email: string, saved = "") => {
    const response = await request("/api/auth/sign-in/email", { email, password }, saved);
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  };
  const create = async (path: string, body: object, login = cookie) => {
    const response = await request(path, body, login);
    expect(response.status).toBe(200);
    return response.json();
  };
  beforeAll(async () => {
    admin = new SQL(url!);
    await admin.unsafe("CREATE DATABASE " + database);
    const isolated = new URL(url!);
    isolated.pathname = "/" + database;
    sql = new SQL(isolated.href);
    const store = drizzle(sql);
    await migrate(store, { migrationsFolder: new URL("../../../../app/drizzle/", import.meta.url).pathname });
    db = store as unknown as PostgresJsDatabase;
    await syncAuthorization(db);
    identity = createIdentityModule({ db, baseURL, secret });
    const root = { email: "root@example.test", name: "Root", password };
    rootId = await identity.bootstrapAdmin(root);
    cookie = await signIn(root.email);
    org = (await create("/api/organizations", { name: "private-team" })).id;
    other = (await create("/api/organizations", { name: "private-other" })).id;
  });
  afterAll(async () => {
    await sql?.close();
    if (admin) await admin.unsafe("DROP DATABASE IF EXISTS " + database);
    await admin?.close();
  });

  test("preview, acceptance and both revoke scopes agree after a race, including past expiry", async () => {
    const preview = "/api/invitations/preview", accept = "/api/invitations/accept";
    for (const [reason, field] of [
      ["INVITATION_ALREADY_ACCEPTED", "usedAt"], ["INVITATION_REVOKED", "revokedAt"], ["INVITATION_EXPIRED", null],
    ] as const) {
      const { token, id } = await create("/api/invitations", { organizationId: org, email });
      expect((await request(preview, { token })).status).toBe(200);
      const revoke = "/invitations/" + id;
      if (field === "revokedAt") expect((await request("/api" + revoke, undefined, cookie, "DELETE")).status).toBe(200);
      await db.update(invitation).set({ expiresAt: new Date(0), ...(field === "usedAt" ? { usedAt: new Date() } : {}) })
        .where(eq(invitation.id, id));
      for (const path of [preview, accept]) await failure(await request(path, { token }), 409, reason);
      for (const prefix of ["/api", "/api/organizations/" + org])
        await failure(await request(prefix + revoke, undefined, cookie, "DELETE"), 409, reason);
      await failure(await request("/api/organizations/" + other + revoke, undefined, cookie, "DELETE"), 404, "INVITATION_NOT_FOUND");
      await failure(await request("/api" + revoke, undefined, "", "DELETE"), 401, "UNAUTHENTICATED");
    }
    for (const path of [preview, accept]) await failure(await request(path, { token: "secret-marker" }), 404, "INVITATION_LINK_INVALID");
  });

  test("obsolete roles, duplicate invitations and organization suspension have distinct reasons", async () => {
    const path = "/api/organizations/" + other;
    const body = { email, role: "member" };
    await failure(await request(path + "/invitations", { ...body, role: "unknown" }, cookie), 400, "INVITATION_ROLE_INVALID");
    const { id, token } = await create(path + "/invitations", body);
    await failure(await request(path + "/invitations", body, cookie), 409, "INVITATION_PENDING");
    await db.update(invitation).set({ role: "retired" }).where(eq(invitation.id, id));
    await failure(await request("/api/invitations/accept", { token }), 409, "INVITATION_ROLE_UNAVAILABLE");
    expect((await request(path, { active: false }, cookie, "PATCH")).status).toBe(200);
    await failure(await request("/api/invitations/preview", { token }), 409, "INVITATION_ORGANIZATION_INACTIVE");
    await failure(await request(path + "/invitations", body, cookie), 409, "INVITATION_ORGANIZATION_DISABLED");
    expect((await request(path + "/invitations/" + id, undefined, cookie, "DELETE")).status).toBe(200);
  });

  test("administrators and membership generations remain protected under the same locks", async () => {
    const accountPath = "/api/users/" + rootId;
    await failure(await request(accountPath, { active: false }, cookie, "PATCH"), 409, "ACCOUNT_SELF_SUSPENSION");
    await failure(await request(accountPath, { role: null }, cookie, "PATCH"), 409, "ACCOUNT_LAST_PLATFORM_ADMIN");
    await failure(await request("/api/me", { name: " " }, cookie, "PATCH"), 400, "ACCOUNT_NAME_REQUIRED");
    await failure(await request("/api/organizations", { name: " " }, cookie), 400, "ORGANIZATION_NAME_REQUIRED");
    const path = "/api/organizations/" + org;
    const address = "private-member@example.test";
    const { token } = await create(path + "/invitations", { email: address, role: "admin" });
    const { id, generation } = await create("/api/invitations/accept", { token, name: "Member", password }, "");
    const member = path + "/members/" + id;
    await failure(await request(member, { role: "unknown" }, cookie, "PATCH"), 403, "ROLE_NOT_ASSIGNABLE");
    await failure(await request(member, { generation: crypto.randomUUID() }, cookie, "DELETE"), 409, "MEMBER_GENERATION_CHANGED");
    await failure(await request(member, { generation }, cookie, "DELETE"), 409, "ORGANIZATION_LAST_ADMIN");
    await failure(await request(member, { active: false }, cookie, "PATCH"), 409, "ORGANIZATION_LAST_ADMIN");
    const limited = await signIn(address);
    await failure(await request("/api/invitations/" + crypto.randomUUID(), undefined, limited, "DELETE"), 403, "PERMISSION_DENIED");
    await failure(await request("/api/organizations/" + other, undefined, limited), 404, "ORGANIZATION_NOT_FOUND");
    const members = await (await request(path + "/members", undefined, cookie)).json();
    expect(members).toMatchObject([{ id, active: true, generation }]);
  });

  test("invalid directory projections freeze the last good revision, conflicts and transport rejections do not", async () => {
    const id = crypto.randomUUID(), generation = "1";
    await db.transaction(tx => syncDirectorySources(tx, [{ id, generation, digest: "a".repeat(64), directory: true }]));
    const root = "/api/enterprise-directories";
    const put = (snapshot: unknown, version = generation) => request(root + "/" + id + "/snapshot", { generation: version, snapshot }, cookie, "PUT");
    const source = async () => (await (await request(root, undefined, cookie)).json())[0];
    const valid = { users: [], groups: [], departments: [], expiresAt: new Date(Date.now() + 600000).toISOString(), revision: 1 };
    expect((await put(valid)).status).toBe(200);
    await failure(await put(valid, "stale"), 409, "DIRECTORY_GENERATION_CHANGED");
    await failure(await put({ ...valid, users: [{ externalUserId: "u", userId: rootId }] }), 409, "DIRECTORY_REVISION_CONFLICT");
    await failure(await put("a".repeat(directorySnapshotBytes + 1024)), 413, "DIRECTORY_SNAPSHOT_SIZE_LIMIT", { maxBytes: directorySnapshotBytes });
    expect(await source()).toMatchObject({ revision: 1, frozen: false, available: true });
    const mapping = { externalUserId: "secret-marker", userId: rootId };
    const dept = { departmentId: "d", name: "private-team", organizationId: org, externalUserIds: ["secret-marker"] };
    for (const [change, status, code] of [
      [{ users: [mapping, mapping] }, 422, "DIRECTORY_DUPLICATE_MAPPING"],
      [{ users: [{ ...mapping, userId: "private-unknown" }] }, 400, "DIRECTORY_USER_UNKNOWN"],
      [{ departments: [{ ...dept, organizationId: crypto.randomUUID() }] }, 422, "DIRECTORY_ORGANIZATION_UNKNOWN"],
      [{ departments: [dept] }, 422, "DIRECTORY_USER_UNMAPPED"],
      [{ expiresAt: new Date(0).toISOString() }, 422, "DIRECTORY_SNAPSHOT_EXPIRED"],
      [{ users: "secret-marker" }, 422, "DIRECTORY_SNAPSHOT_INVALID"],
    ] as const) {
      await failure(await put({ ...valid, revision: 2, ...change }), status, code);
      expect(await source()).toMatchObject({ revision: 1, frozen: true, available: false });
    }
    // A single mapped user in many organizations can exhaust the projection budget
    // even when only one of those organizations is in the snapshot.
    const tenants = await db.insert(organization).values(Array.from({ length: 101 }, () => ({ name: "Tenant" }))).returning();
    await db.insert(member).values(tenants.map(entry => ({ organizationId: entry.id, userId: rootId })));
    const groups = Array.from({ length: 1000 }, (_, i) => ({ groupId: String(i), name: "Group", organizationIds: [org],
      externalUserIds: [mapping.externalUserId] }));
    await failure(await put({ ...valid, revision: 2, users: [mapping], groups }), 422, "DIRECTORY_RELATION_LIMIT", { limit: 100000 });
    expect((await put({ ...valid, revision: 2 })).status).toBe(200);
    expect(await source()).toMatchObject({ revision: 2, frozen: false, available: true });
  });

  test("native login capacity is a precheck, never a hint about whether the target exists", async () => {
    const jar = new Map<string, string>();
    const save = (cookies: string) => {
      for (const pair of cookies.split("; ")) jar.set(pair.split("=")[0]!, pair);
      return [...jar.values()].join("; ");
    };
    let saved = save(cookie);
    for (let i = 1; i < accountSessionLimit; i++) {
      const address = "account-" + i + "@example.test";
      const { token } = await create("/api/invitations", { email: address });
      await create("/api/invitations/accept", { token, name: "Account", password }, "");
      saved = save(await signIn(address, saved));
    }
    await db.insert(user).values({ id: crypto.randomUUID(), name: "Existing", email: "existing@example.test" });
    const path = "/api/auth/sign-in/email";
    for (const address of ["unknown@example.test", "existing@example.test"])
      await failure(await request(path, { email: address, password }, saved), 409, "ACCOUNT_SESSION_LIMIT", { limit: accountSessionLimit });
    const incorrect = await request(path, { email: "root@example.test", password: "incorrect" }, saved);
    expect(incorrect.status).toBe(401);
    expect(await incorrect.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    await failure(await request("/api/account-sessions/unproven/activate", {}, saved), 404, "ACCOUNT_SESSION_EXPIRED");
  });
});
