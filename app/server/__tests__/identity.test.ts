import { afterAll, expect, test } from "bun:test";
import { readApiData } from "@mothership/api/client";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { createIdentityModule } from "@mothership/identity";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const secret = "local-integration-test-secret-do-not-reuse";
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("invite-only accounts and tenant-scoped administration", async () => {
  if (!database) return;
  const identity = createIdentityModule({ db: database.db, baseURL: "http://localhost", secret });
  const app = createApp(identity.plugin);
  const suffix = crypto.randomUUID();
  const root = `root+${suffix}@example.test`;
  const rootPassword = "a unique test password";
  await identity.bootstrapAdmin({ email: root, name: "Root", password: rootPassword });
  const send = (path: string, body?: unknown, cookie?: string, method?: string) => app.handle(new Request(`http://localhost${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: "http://localhost", "X-Forwarded-For": "192.0.2.2" }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  const signIn = async (email: string, password: string) => {
    const response = await send("/api/auth/sign-in/email", { email, password });
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  };
  const email = `member+${suffix}@example.test`;
  expect((await send("/api/auth/sign-up/email", { email, password: rootPassword, name: "Member" })).status).toBe(404);
  const rootCookie = await signIn(root, rootPassword);
  const org = async (name: string) => {
    const response = await send("/api/organizations", { name }, rootCookie);
    expect(response.status).toBe(201);
    return readApiData<{ id: string }>(response);
  };
  const first = await org("First");
  const second = await org("Second");
  expect(first.id).not.toBe(second.id);
  const invitation = await send(`/api/organizations/${first.id}/invitations`, { email, role: "admin" }, rootCookie);
  expect(invitation.status).toBe(201);
  const { token } = await readApiData<{ token: string }>(invitation);
  const join = { token, name: "Member", password: rootPassword };
  expect((await send("/api/invitations/accept", { ...join, token: "incorrect" })).status).toBe(404);
  const simultaneous = await Promise.all([send("/api/invitations/accept", join), send("/api/invitations/accept", join)]);
  expect(simultaneous.map((result) => result.status).sort()).toEqual([200, 409]);
  const cookie = await signIn(email, rootPassword);
  expect((await send(`/api/organizations/${first.id}/members`, undefined, cookie)).status).toBe(200);
  expect((await send(`/api/organizations/${second.id}/members`, undefined, cookie)).status).toBe(404);
  expect((await send("/api/organizations", { name: "Unauthorized" }, cookie)).status).toBe(403);
  const members = await readApiData<{ id: string }[]>(await send(`/api/organizations/${first.id}/members`, undefined, cookie));
  expect((await send(`/api/organizations/${first.id}/members/${members[0]!.id}`, { active: false }, rootCookie, "PATCH")).status).toBe(409);
});

test.skipIf(!database)("self-service password changes verify credentials and replace sessions", async () => {
  if (!database) return;
  const identity = createIdentityModule({ db: database.db, baseURL: "http://localhost", secret });
  const app = createApp(identity.plugin);
  const suffix = crypto.randomUUID();
  const email = `password-member+${suffix}@example.test`;
  const root = `password-root+${suffix}@example.test`;
  const password = "original test password";
  const newPassword = "replacement test password";
  // Separate clients keep rate limiting from masking the credential validation cases.
  let clientAddress = 10;
  const send = (path: string, body?: unknown, cookie?: string, origin = "http://localhost") => app.handle(new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "X-Forwarded-For": `192.0.2.${clientAddress++}`, ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  const cookies = (response: Response) => response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  await identity.bootstrapAdmin({ email: root, name: "Root", password });
  const rootCookie = cookies(await send("/api/auth/sign-in/email", { email: root, password }));
  const org = await readApiData<{ id: string }>(await send("/api/organizations", { name: "Password changes" }, rootCookie));
  const invitation = await readApiData<{ token: string }>(await send(`/api/organizations/${org.id}/invitations`, { email, role: "member" }, rootCookie));
  expect((await send("/api/invitations/accept", { token: invitation.token, name: "Member", password })).status).toBe(200);
  const cookie = cookies(await send("/api/auth/sign-in/email", { email, password }));
  const otherCookie = cookies(await send("/api/auth/sign-in/email", { email, password }));
  const change = { currentPassword: password, newPassword, revokeOtherSessions: true };
  expect((await send("/api/auth/change-password", change)).status).toBe(401);
  expect((await send("/api/auth/change-password", { ...change, currentPassword: "incorrect password" }, cookie)).status).toBe(400);
  for (const invalid of ["short", "p".repeat(129)]) {
    expect((await send("/api/auth/change-password", { ...change, newPassword: invalid }, cookie)).status).toBe(400);
  }
  expect((await send("/api/auth/change-password", change, cookie, "https://untrusted.example")).status).toBe(403);
  const updated = await send("/api/auth/change-password", change, cookie);
  expect(updated.status).toBe(200);
  expect((await send("/api/me", undefined, cookies(updated))).status).toBe(200);
  expect((await send("/api/me", undefined, cookie)).status).toBe(401);
  expect((await send("/api/me", undefined, otherCookie)).status).toBe(401);
  expect((await send("/api/auth/sign-in/email", { email, password })).status).toBe(401);
  expect((await send("/api/auth/sign-in/email", { email, password: newPassword })).status).toBe(200);
  expect((await send("/api/auth/sign-in/email", { email: root, password })).status).toBe(200);
  expect((await send("/api/auth/change-password", undefined, rootCookie)).status).toBe(404);
  expect((await send("/api/auth/reset-password", { newPassword }, rootCookie)).status).toBe(404);
});
