import { afterAll, expect, test } from "bun:test";
import { createIdentityModule } from "@mothership/identity";
import { createSandboxesModule, type Cluster } from "@mothership/sandboxes";
import { openDatabase } from "./db/database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("a concurrent start uses one allocation and a different member cannot start it", async () => {
  if (!database) return;
  const identity = createIdentityModule({ db: database.db, baseURL: "http://localhost", secret: "isolated-database-test-secret" });
  const key = crypto.randomUUID();
  const userId = await identity.bootstrapAdmin({ name: "Admin", email: `${key}@example.test`, password: "sample-password" });
  const actor = { userId, email: `${key}@example.test`, platformAdmin: true };
  const request = (path: string, body: unknown) => identity.plugin.handle(new Request("http://localhost" + path, {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: "http://localhost", "X-Forwarded-For": "192.0.2.3" },
  }));
  const signIn = await request("/api/auth/sign-in/email", { email: actor.email, password: "sample-password" });
  const cookie = signIn.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const orgResponse = await identity.plugin.handle(new Request("http://localhost/api/organizations", {
    method: "POST", body: JSON.stringify({ name: "Sandbox test" }), headers: { Cookie: cookie, "Content-Type": "application/json" },
  }));
  const org = await orgResponse.json() as { id: string };
  const invite = await identity.plugin.handle(new Request(`http://localhost/api/organizations/${org.id}/invitations`, {
    method: "POST", body: JSON.stringify({ email: `assignee+${key}@example.test`, role: "member" }),
    headers: { Cookie: cookie, "Content-Type": "application/json" },
  }));
  const member = await (await request("/api/invitations/accept", {
    token: (await invite.json()).token, name: "Assignee", password: "sample-password",
  })).json() as { id: string; userId: string };
  let attempts = 0;
  const cluster: Cluster = {
    async create() { attempts++; await Bun.sleep(10); return { state: "active", providerId: "native", expiresAt: new Date(Date.now() + 60000) }; },
    async get() { return { state: "active", providerId: "native", expiresAt: new Date(Date.now() + 60000) }; },
    async remove() { return true; },
  };
  const sandboxes = createSandboxesModule({
    db: database.db, identity, cluster, image: "example/dsh:test", persistent: false,
  });
  const allocation = await sandboxes.service.assign(actor, org.id, member.id);
  const starts = await Promise.all([sandboxes.service.start(actor, org.id, allocation.id), sandboxes.service.start(actor, org.id, allocation.id)]);
  expect(attempts).toBe(1);
  expect(starts.some((item) => item.state === "ready")).toBe(true);
  expect((await sandboxes.service.mine({ ...actor, platformAdmin: false, userId: member.userId }, org.id))?.id).toBe(allocation.id);
  await expect(sandboxes.service.start({ ...actor, platformAdmin: false }, org.id, allocation.id)).rejects.toThrow();
});
