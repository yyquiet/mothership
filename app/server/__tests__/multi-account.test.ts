import { afterAll, beforeAll, expect, test } from "bun:test";
import { createIdentityModule } from "@mothership/identity";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { session } from "@mothership/identity/db";
import { eq } from "drizzle-orm";
import { createWorkbenchSessions } from "../workbench/sessions";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
const identity = database && createIdentityModule({ db: database.db, baseURL: "http://localhost", secret: "multi-account-test-secret-not-for-production" });
const app = identity && createApp(identity.plugin);
const suffix = crypto.randomUUID();
const password = "multi account unique password";
const users = Array.from({ length: 6 }, (_, i) => ({ email: `multi-${i}-${suffix}@example.test`, name: `Account ${i}`, password }));
type AccountSession = { id: string; userId: string; name: string; email: string; active: boolean };
let address = 30;

/** Applies real Set-Cookie replacement and expiry while keeping each browser's jar isolated. */
function browser() {
  const jar = new Map<string, string>();
  const send = async (path: string, method = "GET", body?: unknown, options: { origin?: string; account?: string } = {}) => {
    const response = await app!.handle(new Request(`http://localhost${path}`, { method,
      headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), Origin: options.origin ?? "http://localhost",
        "Content-Type": "application/json", "X-Forwarded-For": `192.0.2.${address++}`,
        ...(options.account ? { "X-Mothership-Account": options.account } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(";")[0]!; const index = pair.indexOf("=");
      if (/max-age=0(?:;|$)/i.test(value)) jar.delete(pair.slice(0, index));
      else jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  };
  return Object.assign(send, { discardRetained: () => { for (const key of jar.keys()) if (key.includes("_multi-")) jar.delete(key); },
    cookieHeader: () => [...jar].map(([key, value]) => `${key}=${value}`).join("; ") });
}
beforeAll(async () => { if (identity) for (const user of users) await identity.bootstrapAdmin(user); });
afterAll(() => database?.client.end());

test.skipIf(!database)("device accounts remain available, expose only metadata and activate by authorized session ID", async () => {
  const first = browser(), foreign = browser();
  expect((await first("/api/auth/sign-in/email", "POST", users[0])).status).toBe(200);
  expect((await first("/api/auth/sign-in/email", "POST", users[1])).status).toBe(200);
  const response = await first("/api/account-sessions"); expect(response.status).toBe(200);
  const sessions = await response.json() as AccountSession[];
  expect(sessions.map(s => s.name).sort()).toEqual(["Account 0", "Account 1"]);
  for (const session of sessions) expect(Object.keys(session).sort()).toEqual(["active", "email", "id", "name", "userId"]);
  const a = sessions.find(s => s.name === "Account 0")!, b = sessions.find(s => s.name === "Account 1")!;
  expect(b.active).toBe(true);
  const activated = await first(`/api/account-sessions/${a.id}/activate`, "POST", {});
  expect(activated.status).toBe(200); expect(await activated.json()).toEqual({ ok: true });
  expect((await (await first("/api/me")).json() as {userId:string}).userId).toBe(a.userId);
  expect((await first("/api/organizations", "POST", { name: "Must not create" }, { account: b.userId })).status).toBe(409);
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
  expect((await (await send("/api/me")).json() as {name:string}).name).toBe("Account 4");
  expect((await send("/api/auth/sign-in/email", "POST", users[0])).status).toBe(200);
  expect((await (await send("/api/account-sessions")).json() as unknown[]).length).toBe(5);
});

test.skipIf(!database)("exiting one account preserves the other; all-account logout revokes retained identities", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]); await send("/api/auth/sign-in/email", "POST", users[1]);
  const sessions = await (await send("/api/account-sessions")).json() as AccountSession[];
  const current = sessions.find(s => s.active)!;
  expect((await send(`/api/account-sessions/${current.id}`, "DELETE")).status).toBe(200);
  expect((await (await send("/api/account-sessions")).json() as AccountSession[]).map(s => s.name)).toEqual(["Account 0"]);
  expect((await (await send("/api/me")).json() as {name:string}).name).toBe("Account 0");
  expect((await send(`/api/account-sessions/${current.id}/activate`, "POST", {})).status).toBe(404);
  expect((await send("/api/auth/sign-out", "POST", {})).status).toBe(200);
  expect((await send("/api/me")).status).toBe(401);
  expect(await (await send("/api/account-sessions")).json()).toEqual([]);
});

test.skipIf(!database)("existing single-session browsers retain their original account when adding another", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]); send.discardRetained();
  expect((await (await send("/api/account-sessions")).json() as AccountSession[]).map(s => s.name)).toEqual(["Account 0"]);
  await send("/api/auth/sign-in/email", "POST", users[1]);
  const accounts = await (await send("/api/account-sessions")).json() as AccountSession[];
  expect(accounts.map(s => s.name).sort()).toEqual(["Account 0", "Account 1"]);
  expect((await send(`/api/account-sessions/${accounts.find(s => s.name === "Account 0")!.id}/activate`, "POST", {})).status).toBe(200);
});

test.skipIf(!database)("expired retained cookies do not consume slots or lose the newly added account", async () => {
  const send = browser();
  for (const user of users.slice(0, 5)) await send("/api/auth/sign-in/email", "POST", user);
  const accounts = await (await send("/api/account-sessions")).json() as AccountSession[];
  await database!.db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, accounts.find(s => s.name === "Account 3")!.id));
  expect((await send("/api/auth/sign-in/email", "POST", users[5])).status).toBe(200);
  await send(`/api/account-sessions/${accounts.find(s => s.name === "Account 0")!.id}/activate`, "POST", {});
  expect((await (await send("/api/account-sessions")).json() as AccountSession[]).map(s => s.name).sort()).toEqual(["Account 0", "Account 1", "Account 2", "Account 4", "Account 5"]);
});

test.skipIf(!database)("an open workbench retains its original identity through switching and loses access after that session is revoked", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]);
  const original = await (await send("/api/me")).json() as { userId: string };
  const workbenches = createWorkbenchSessions();
  const ticket = workbenches.issue({ workspaceId: "workspace-a", organizationId: "organization-a", identityCookie: send.cookieHeader() });
  const connection = workbenches.redeem(ticket!, "workspace-a")!;
  const stored = workbenches.read(connection, "workspace-a")!;
  await send("/api/auth/sign-in/email", "POST", users[1]);
  const accounts = await (await send("/api/account-sessions")).json() as AccountSession[];
  const originalHeaders = new Headers({ Cookie: stored.identityCookie });
  expect((await identity!.actor(originalHeaders))?.userId).toBe(original.userId);
  await send(`/api/account-sessions/${accounts.find(a => a.userId === original.userId)!.id}`, "DELETE");
  expect(await identity!.actor(originalHeaders)).toBeNull();
  expect((await send("/api/me")).status).toBe(200);
});

test.skipIf(!database)("password changes and all-account logout reject stale identities while preserving other retained accounts", async () => {
  const send = browser();
  await send("/api/auth/sign-in/email", "POST", users[0]);
  const a = await (await send("/api/me")).json() as { userId: string };
  await send("/api/auth/sign-in/email", "POST", users[1]);
  expect((await send("/api/auth/change-password", "POST", { currentPassword: password, newPassword: "must not change the second account", revokeOtherSessions: true }, { account: a.userId })).status).toBe(409);
  expect((await send("/api/auth/sign-out", "POST", {}, { account: a.userId })).status).toBe(409);
  const accounts = await (await send("/api/account-sessions")).json() as AccountSession[];
  const b = accounts.find(s => s.name === "Account 1")!;
  await send(`/api/account-sessions/${accounts.find(s => s.userId === a.userId)!.id}/activate`, "POST", {});
  const changed = await send("/api/auth/change-password", "POST", { currentPassword: password, newPassword: "changed account test password", revokeOtherSessions: true });
  expect(changed.status).toBe(200);
  expect((await send(`/api/account-sessions/${b.id}/activate`, "POST", {})).status).toBe(200);
  expect((await (await send("/api/me")).json() as {name:string}).name).toBe("Account 1");
});
