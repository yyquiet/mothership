import { afterAll, expect, test } from "bun:test";
import { createIdentityModule } from "@mothership/identity";
import { createSandboxesModule, type Cluster } from "@mothership/sandboxes";
import { openDatabase } from "../db/database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("a concurrent start uses one allocation and a different member cannot start it", async () => {
  if (!database) return;
  const identity = createIdentityModule({ db: database.db, baseURL: "http://localhost", secret: "isolated-database-test-secret" });
  const key = crypto.randomUUID();
  const userId = await identity.bootstrapAdmin({ name: "Admin", email: `${key}@example.test`, password: "sample-password" });
  const login = { userId, email: `${key}@example.test`, platformAdmin: true };
  const request = (path: string, body: unknown) => identity.plugin.handle(new Request("http://localhost" + path, {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: "http://localhost", "X-Forwarded-For": "192.0.2.3" },
  }));
  const signIn = await request("/api/auth/sign-in/email", { email: login.email, password: "sample-password" });
  const cookie = signIn.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const actor = (await identity.actor(new Headers({ cookie })))!;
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
  let releases = 0;
  const cluster: Cluster = {
    async inspectRuntime() { return { state: "running", canStart: false }; },
    async start() { throw new Error("Unexpected start"); },
    async ready() { return true; },
    runtime: {
      async initialize() {}, async pools() { return [{id:"default", name:"Default", tags:["usage:workspace"], status:"active", schedulingMode:"count", defaultLeaseSeconds:2592000, maxLeaseSeconds:94608000}]; },
      async nodes() { return [await this.node("sandbox-test-node")]; }, async node(id) { return { id, name:id, poolId:"default", status:"active", healthStatus:"healthy",
        configurationEtag:'"test-config"', transportMode:"direct", baseUrl:"http://test-node",workspaceRoot:"/workspace",maxSandboxes:10,cpuCapacity:null,memoryCapacityMb:null,diskCapacityGb:null}; },
      async inventory() { return {bindings:[],unbound:[]}; },async native() { return new Response(null,{status:204}); },async mutate() {},
    },
    async create() { attempts++; await Bun.sleep(10); return { state: "active", nodeId:"sandbox-test-node", poolId:"default", providerId: "native", expiresAt: new Date(Date.now() + 60000) }; },
    async get() { return { state: "active", nodeId:"sandbox-test-node", poolId:"default", providerId: "native", expiresAt: new Date(Date.now() + 60000) }; },
    async remove() { releases++; return true; },
    async forgetReleased() { throw new Error("Unexpected release receipt"); },
  };
  const sandboxes = createSandboxesModule({
    db: database.db, identity, cluster, image: "example/dsh:test", persistent: true,
  });
  const allocation = await sandboxes.service.assign(actor, org.id, member.id);
  const starts = await Promise.all([sandboxes.service.start(actor, org.id, allocation.id), sandboxes.service.start(actor, org.id, allocation.id)]);
  expect(attempts).toBe(1);
  expect(starts.some((item) => item.state === "ready")).toBe(true);
  expect((await sandboxes.service.mine({ ...actor, permissions: {}, platformAdmin: false, userId: member.userId }, org.id))?.id).toBe(allocation.id);
  await expect(sandboxes.service.start({ ...actor, permissions: {}, platformAdmin: false }, org.id, allocation.id)).rejects.toThrow();
  const owner = { ...actor, permissions: {}, platformAdmin: false, userId: member.userId };
  await expect(sandboxes.service.stop(owner, org.id, allocation.id)).rejects.toThrow();
  expect(await sandboxes.service.ownedTarget(actor, org.id, allocation.id)).toBeNull();
  const running = starts.find((row) => row.state === "ready")!;
  expect(await sandboxes.service.runtimeScope(running.instanceId!)).toEqual({ organizationId: org.id, memberId: member.id });
  const suspended = await identity.plugin.handle(new Request(`http://localhost/api/organizations/${org.id}/members/${member.id}`, {
    method: "PATCH", body: JSON.stringify({ active: false }), headers: { Cookie: cookie, "Content-Type": "application/json" },
  }));
  expect(suspended.status).toBe(200);
  expect(await sandboxes.service.runtimeScope(running.instanceId!)).toBeNull();
  await sandboxes.service.reconcileSuspensions();
  expect(releases).toBe(1);
  expect((await sandboxes.service.list(actor, org.id))[0]?.state).toBe("stopped");
});
