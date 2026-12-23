import { afterAll, beforeAll, expect, test } from "bun:test";
import { createIdentityModule } from "@mothership/identity";
import { readApiData } from "@mothership/api/client";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { session } from "@mothership/identity/db";
import { eq } from "drizzle-orm";
import { redisSessionStore } from "../workbench/session-store";
import { createWorkbenchSessions } from "../workbench/sessions";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
const identity = database && createIdentityModule({ db: database.db, baseURL: "http://localhost", secret: "multi-account-test-secret-not-for-production" });
const app = identity && createApp(identity.plugin);
const suffix = crypto.randomUUID();
const password = "multi account unique password";
const users = Array.from({ length: 8 }, (_, i) => ({ email: `multi-${i}-${suffix}@example.test`, name: `Account ${i}`, password }));
type AccountSession = { id: string; userId: string; name: string; email: string; active: boolean };
let address = 30;

/** Applies real Set-Cookie replacement and expiry while keeping each browser's jar isolated. */
function browser(application: Pick<NonNullable<typeof app>, "handle"> = app!) {
  const jar = new Map<string, string>();
  const send = async (path: string, method = "GET", body?: unknown, options: { origin?: string; account?: string; encoded?: boolean } = {}) => {
    const response = await application.handle(new Request(`http://localhost${path}`, { method,
      headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), Origin: options.origin ?? "http://localhost",
        "Content-Type": options.encoded ? "application/x-www-form-urlencoded" : "application/json", "X-Forwarded-For": `192.0.2.${address++}`,
        ...(options.account ? { "X-Mothership-Account": options.account } : {}) },
      ...(body === undefined ? {} : { body: options.encoded ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body) }),
    }));
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(";")[0]!; const index = pair.indexOf("=");
      if (/max-age=0(?:;|$)/i.test(value)) jar.delete(pair.slice(0, index));
      else jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  };
  return Object.assign(send, {
    me: async () => readApiData<{ userId: string; name: string }>(await send("/api/me")),
    sessions: async () => readApiData<AccountSession[]>(await send("/api/account-sessions")),
    discardRetained: () => { for (const key of jar.keys()) if (key.includes("_multi-")) jar.delete(key); },
    cookieHeader: () => [...jar].map(([key, value]) => `${key}=${value}`).join("; ") });
}
beforeAll(async () => { if (identity) for (const user of users) await identity.bootstrapAdmin(user); });
afterAll(() => database?.client.end());

test.skipIf(!database)("device accounts remain available, expose only metadata and activate by authorized session ID", async () => {
  const first = browser(), foreign = browser();
  expect((await first("/api/auth/sign-in/email", "POST", users[0])).status).toBe(200);
  expect((await first("/api/auth/sign-in/email", "POST", users[1])).status).toBe(200);
  const response = await first("/api/account-sessions"); expect(response.status).toBe(200);
  const sessions = await readApiData<AccountSession[]>(response);
  expect(sessions.map(s => s.name).sort()).toEqual(["Account 0", "Account 1"]);
  for (const session of sessions) expect(Object.keys(session).sort()).toEqual(["active", "email", "id", "name", "userId"]);
  const a = sessions.find(s => s.name === "Account 0")!, b = sessions.find(s => s.name === "Account 1")!;
  expect(b.active).toBe(true);
  const activated = await first(`/api/account-sessions/${a.id}/activate`, "POST", {});
  expect(activated.status).toBe(200); expect(await readApiData(activated)).toEqual({ ok: true });
  expect((await first.me()).userId).toBe(a.userId);
  const mismatch = await first("/api/organizations", "POST", { name: "Must not create" }, { account: b.userId });
  expect(mismatch.status).toBe(409);
  await expect(readApiData(mismatch)).rejects.toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
  expect((await foreign(`/api/account-sessions/${a.id}/activate`, "POST", {})).status).toBe(404);
  expect((await foreign(`/api/account-sessions/${a.id}`, "DELETE")).status).toBe(404);
  expect((await first(`/api/account-sessions/${b.id}/activate`, "POST", {}, { origin: "https://untrusted.example" })).status).toBe(403);
  expect((await first(`/api/account-sessions/${b.id}`, "DELETE", undefined, { origin: "https://untrusted.example" })).status).toBe(403);
  expect((await first("/api/me")).status).toBe(200);
});

test.skipIf(!database)("failed additions preserve the current account and the browser enforces five retained accounts", async () => {
  const send = browser();
  for (const user of users.slice(0, 5)) expect((await send("/api/auth/sign-in/email", "POST", user)).status).toBe(200);
  expect((await send("/api/auth/sign-in/email", "POST", users[5])).status).toBe(409);
  expect((await send("/api/auth/sign-in/email", "POST", { ...users[4], password: "incorrect password" })).status).toBe(401);
  expect((await send.me()).name).toBe("Account 4");
  expect((await send("/api/auth/sign-in/email", "POST", users[0])).status).toBe(200);
  expect((await send.sessions()).length).toBe(5);
});

test.skipIf(!database)("exiting one account preserves the other; all-account logout revokes retained identities", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]); await send("/api/auth/sign-in/email", "POST", users[1]);
  const sessions = await send.sessions();
  const current = sessions.find(s => s.active)!;
  expect((await send(`/api/account-sessions/${current.id}`, "DELETE")).status).toBe(200);
  expect((await send.sessions()).map(s => s.name)).toEqual(["Account 0"]);
  expect((await send.me()).name).toBe("Account 0");
  expect((await send(`/api/account-sessions/${current.id}/activate`, "POST", {})).status).toBe(404);
  expect((await send("/api/auth/sign-out", "POST", {})).status).toBe(200);
  expect((await send("/api/me")).status).toBe(401);
  expect(await send.sessions()).toEqual([]);
});

test.skipIf(!database)("existing single-session browsers retain their original account when adding another", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]); send.discardRetained();
  expect((await send.sessions()).map(s => s.name)).toEqual(["Account 0"]);
  await send("/api/auth/sign-in/email", "POST", users[1]);
  const accounts = await send.sessions();
  expect(accounts.map(s => s.name).sort()).toEqual(["Account 0", "Account 1"]);
  expect((await send(`/api/account-sessions/${accounts.find(s => s.name === "Account 0")!.id}/activate`, "POST", {})).status).toBe(200);
});

test.skipIf(!database)("expired retained cookies do not consume slots or lose the newly added account", async () => {
  const send = browser();
  for (const user of users.slice(0, 5)) await send("/api/auth/sign-in/email", "POST", user);
  const accounts = await send.sessions();
  await database!.db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, accounts.find(s => s.name === "Account 3")!.id));
  expect((await send("/api/auth/sign-in/email", "POST", users[5])).status).toBe(200);
  await send(`/api/account-sessions/${accounts.find(s => s.name === "Account 0")!.id}/activate`, "POST", {});
  expect((await send.sessions()).map(s => s.name).sort()).toEqual(["Account 0", "Account 1", "Account 2", "Account 4", "Account 5"]);
});

test.skipIf(!database)("workbench persistence keeps the active login and its refresh opt-out only", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", { ...users[0], rememberMe: false });
  const cookie = await identity!.workbenchCookie(send.cookieHeader() + "; ignored=fixture");
  expect(cookie.includes("dont_remember")).toBe(true);
  expect(cookie.split("; ")).toHaveLength(2);
  expect((await identity!.actor(new Headers({ Cookie: cookie })))?.userId).toBe((await send.me()).userId);
  await expect(identity!.workbenchCookie("ignored=fixture")).rejects.toThrow("Missing or ambiguous");
  await expect(identity!.workbenchCookie(cookie + "; " + cookie)).rejects.toThrow("Missing or ambiguous");
});

test.skipIf(!database)("an open workbench retains its original identity through switching and loses access after that session is revoked", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[2]);
  await send("/api/auth/sign-in/email", "POST", users[0]);
  const original = await send.me();
  const redis = process.env.MOTHERSHIP_TEST_REDIS_URL;
  const sessions = () => createWorkbenchSessions(Date.now, 1, redis ? redisSessionStore(redis, suffix, identity!.workbenchCookie) : undefined);
  const workbenches = sessions();
  const ticket = workbenches.issue({ workspaceId: "workspace-a", organizationId: "organization-a", userId: original.userId,
    identityCookie: send.cookieHeader() + "; unrelated=fixture" });
  const { selector, proof } = workbenches.bind(ticket!, "workspace-a")!;
  const connection = (await workbenches.redeem(selector, "workspace-a", proof))!;
  workbenches.close();
  await send("/api/auth/sign-in/email", "POST", users[1]);
  const accounts = await send.sessions();
  const restored = redis ? sessions() : workbenches;
  try {
    await restored.restore(connection, "workspace-a");
  } finally { restored.close(); }
  const originalHeaders = new Headers({ Cookie: restored.read(connection, "workspace-a")!.identityCookie });
  if (redis) {
    const cookie = originalHeaders.get("cookie")!;
    expect(cookie.includes("_multi-")).toBe(false);
    expect(cookie.includes("unrelated=")).toBe(false);
  }
  expect((await identity!.actor(originalHeaders))?.userId).toBe(original.userId);
  await send(`/api/account-sessions/${accounts.find(a => a.userId === original.userId)!.id}`, "DELETE");
  expect(await identity!.actor(originalHeaders)).toBeNull();
  expect((await send("/api/me")).status).toBe(200);
});

test.skipIf(!database)("password changes and all-account logout reject stale identities while preserving other retained accounts", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]);
  const a = await send.me();
  await send("/api/auth/sign-in/email", "POST", users[1]);
  expect((await send("/api/auth/change-password", "POST", { currentPassword: password, newPassword: "must not change the second account", revokeOtherSessions: true }, { account: a.userId })).status).toBe(409);
  expect((await send("/api/auth/sign-out", "POST", {}, { account: a.userId })).status).toBe(409);
  const accounts = await send.sessions();
  const b = accounts.find(s => s.name === "Account 1")!;
  await send(`/api/account-sessions/${accounts.find(s => s.userId === a.userId)!.id}/activate`, "POST", {});
  const changed = await send("/api/auth/change-password", "POST", { currentPassword: password, newPassword: "changed account test password", revokeOtherSessions: true });
  expect(changed.status).toBe(200);
  expect((await send(`/api/account-sessions/${b.id}/activate`, "POST", {})).status).toBe(200);
  expect((await send.me()).name).toBe("Account 1");
});

test.skipIf(!database)("stale account-management forms cannot add, activate or revoke sessions under a different active account", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[1]);
  const old = await send.me();
  await send("/api/auth/sign-in/email", "POST", users[2]);
  const accounts = await send.sessions();
  const target = accounts.find(s => s.userId === old.userId)!;
  expect((await send("/api/auth/sign-in/email", "POST", users[3], { account: old.userId })).status).toBe(409);
  expect((await send(`/api/account-sessions/${target.id}/activate`, "POST", {}, { account: old.userId })).status).toBe(409);
  expect((await send(`/api/account-sessions/${target.id}`, "DELETE", undefined, { account: old.userId })).status).toBe(409);
  expect((await send("/api/account-sessions/deactivate", "POST", {}, { account: old.userId })).status).toBe(409);
  expect((await send.me()).name).toBe("Account 2");
  expect((await send(`/api/account-sessions/${target.id}/activate`, "POST", {})).status).toBe(200);
});

test.skipIf(!database)("full-device password rotation keeps the replacement session available after switching away", async () => {
  const send = browser();
  for (const user of users.slice(1, 6)) await send("/api/auth/sign-in/email", "POST", user);
  expect((await send("/api/auth/change-password", "POST", { currentPassword: password, newPassword: "rotated fifth account password", revokeOtherSessions: true })).status).toBe(200);
  const accounts = await send.sessions();
  await send(`/api/account-sessions/${accounts.find(s => s.name === "Account 1")!.id}/activate`, "POST", {});
  const retained = await send.sessions();
  expect(retained.map(s => s.name).sort()).toEqual(["Account 1", "Account 2", "Account 3", "Account 4", "Account 5"]);
  expect((await send(`/api/account-sessions/${retained.find(s => s.name === "Account 5")!.id}/activate`, "POST", {})).status).toBe(200);
});

test.skipIf(!database)("overlapping additions from the same cookie snapshot cannot claim the last slot twice", async () => {
  const send = browser();
  for (const user of users.slice(1, 5)) await send("/api/auth/sign-in/email", "POST", user);
  const responses = await Promise.all([send("/api/auth/sign-in/email", "POST", users[6]), send("/api/auth/sign-in/email", "POST", users[7])]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await send.sessions()).length).toBe(5);
});

test.skipIf(!database)("non-JSON sign-in cannot bypass the account-cap preflight", async () => {
  const send = browser();
  for (const user of users.slice(1, 5)) await send("/api/auth/sign-in/email", "POST", user);
  expect((await send("/api/auth/sign-in/email", "POST", users[6], { encoded: true })).status).toBe(415);
  expect((await send.me()).name).toBe("Account 4");
});

test.skipIf(!database)("invitation account selection can leave the active identity without revoking retained accounts or workbenches", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[1]);
  const original = new Headers({ Cookie: send.cookieHeader() });
  await send("/api/auth/sign-in/email", "POST", users[2]);
  expect((await send("/api/account-sessions/deactivate", "POST", {}, { origin: "https://untrusted.example" })).status).toBe(403);
  expect((await send("/api/account-sessions/deactivate", "POST", {})).status).toBe(200);
  expect((await send("/api/me")).status).toBe(401);
  const sessions = await send.sessions();
  expect(sessions.map(s => s.name).sort()).toEqual(["Account 1", "Account 2"]);
  expect(sessions.some(s => s.active)).toBe(false);
  expect((await identity!.actor(original))?.email).toBe(users[1]!.email);
  expect((await send(`/api/account-sessions/${sessions[0]!.id}/activate`, "POST", {})).status).toBe(200);
});

test.skipIf(!database)("device locking does not deadlock authentication when the database pool has one connection", async () => {
  const connection = postgres(process.env.MOTHERSHIP_TEST_DATABASE_URL!, { max: 1 });
  try {
    const isolated = createIdentityModule({ db: drizzle(connection), baseURL: "http://localhost", secret: "single-connection-account-test-secret" });
    const send = browser(createApp(isolated.plugin));
    expect((await send("/api/auth/sign-in/email", "POST", users[1])).status).toBe(200);
    const request = send("/api/auth/sign-in/email", "POST", users[2]);
    const response = await Promise.race([request, Bun.sleep(1800).then(() => { throw new Error("Authentication deadlocked on its own device-lock connection"); })]);
    expect(response.status).toBe(200);
  } finally { await connection.end({ timeout: 0 }); }
});

test.skipIf(!database)("invitation guest selection retains a pre-upgrade single-session account", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[1]); send.discardRetained();
  expect((await send("/api/account-sessions/deactivate", "POST", {})).status).toBe(200);
  expect((await send("/api/me")).status).toBe(401);
  const retained = await send.sessions();
  expect(retained.map(s => s.name)).toEqual(["Account 1"]);
  expect((await send(`/api/account-sessions/${retained[0]!.id}/activate`, "POST", {})).status).toBe(200);
});

test.skipIf(!database)("suspended device accounts disappear and need fresh login after restore while other retained accounts remain usable", async () => {
  const accounts = ["Suspended", "Retained", "Controller"].map(name => ({
    email: `suspension-${name.toLowerCase()}-${crypto.randomUUID()}@example.test`, name, password,
  }));
  for (const account of accounts) await identity!.bootstrapAdmin(account);
  const send = browser(), admin = browser();
  expect((await send("/api/auth/sign-in/email", "POST", accounts[1])).status).toBe(200);
  expect((await send("/api/auth/sign-in/email", "POST", accounts[0])).status).toBe(200);
  const originalCookie = new Headers({ Cookie: send.cookieHeader() });
  const original = await send.sessions();
  const suspended = original.find(account => account.name === "Suspended")!;
  const retained = original.find(account => account.name === "Retained")!;
  expect((await admin("/api/auth/sign-in/email", "POST", accounts[2])).status).toBe(200);
  expect((await admin(`/api/users/${suspended.userId}`, "PATCH", { active: false })).status).toBe(200);
  expect((await send("/api/me")).status).toBe(401);
  expect(await identity!.actor(originalCookie)).toBeNull();
  expect(await send.sessions()).toEqual([{ ...retained, active: false }]);
  expect((await send(`/api/account-sessions/${suspended.id}/activate`, "POST", {})).status).toBe(404);
  expect((await send(`/api/account-sessions/${retained.id}/activate`, "POST", {})).status).toBe(200);
  expect((await send.me()).userId).toBe(retained.userId);
  expect((await send("/api/auth/sign-in/email", "POST", accounts[0])).status).toBe(401);
  expect((await admin(`/api/users/${suspended.userId}`, "PATCH", { active: true })).status).toBe(200);
  expect(await identity!.actor(originalCookie)).toBeNull();
  expect((await send(`/api/account-sessions/${suspended.id}/activate`, "POST", {})).status).toBe(404);
  expect((await send.me()).userId).toBe(retained.userId);
  expect((await send("/api/auth/sign-in/email", "POST", accounts[0])).status).toBe(200);
  const refreshed = await send.sessions();
  expect(refreshed.find(account => account.userId === suspended.userId)).toMatchObject({ active: true });
  expect(refreshed.find(account => account.userId === suspended.userId)!.id).not.toBe(suspended.id);
  expect((await send(`/api/account-sessions/${retained.id}/activate`, "POST", {})).status).toBe(200);
  expect((await send.me()).userId).toBe(retained.userId);
});
