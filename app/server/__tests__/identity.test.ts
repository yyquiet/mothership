import { afterAll, expect, test } from "bun:test";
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
    expect(response.status).toBe(200);
    return await response.json() as { id: string };
  };
  const first = await org("First");
  const second = await org("Second");
  expect(first.id).not.toBe(second.id);
  const invitation = await send(`/api/organizations/${first.id}/invitations`, { email, role: "admin" }, rootCookie);
  expect(invitation.status).toBe(200);
  const { token } = await invitation.json() as { token: string };
  const join = { token, name: "Member", password: rootPassword };
  expect((await send("/api/invitations/accept", { ...join, token: "incorrect" })).status).toBe(404);
  const simultaneous = await Promise.all([send("/api/invitations/accept", join), send("/api/invitations/accept", join)]);
  expect(simultaneous.map((result) => result.status).sort()).toEqual([200, 409]);
  const cookie = await signIn(email, rootPassword);
  expect((await send(`/api/organizations/${first.id}/members`, undefined, cookie)).status).toBe(200);
  expect((await send(`/api/organizations/${second.id}/members`, undefined, cookie)).status).toBe(404);
  expect((await send("/api/organizations", { name: "Unauthorized" }, cookie)).status).toBe(403);
  const members = await (await send(`/api/organizations/${first.id}/members`, undefined, cookie)).json() as { id: string }[];
  expect((await send(`/api/organizations/${first.id}/members/${members[0]!.id}`, { active: false }, rootCookie, "PATCH")).status).toBe(409);
});
