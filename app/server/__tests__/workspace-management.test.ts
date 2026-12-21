import { afterAll, expect, test } from "bun:test";
import { createDshResourcePreferences } from "@mothership/dsh-integration";
import { manifestAccess } from "../workbench/manifest-access";
import { workspaceManifest } from "./workspace-manifest";
import { pluginRuntimeIdentity } from "../workbench/plugin-runtime";
import { createCluster, createSandboxesModule, planMemberWorkspaces, resourceKey } from "@mothership/sandboxes";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { openDatabase } from "../db/database";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL
  ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL)
  : null;
afterAll(() => database?.client.end());

/** Serves the Cluster wire protocol while PostgreSQL and both HTTP modules run normally. */
async function fixture(lifecycle = planMemberWorkspaces) {
  const isolated = await temporaryDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL!, database!.client);
  const db = isolated.db;
  const f = await enterpriseFixture(db, lifecycle);
  const pools = ["default", "budget"].map((id) => ({
    id,
    name: id,
    tags: ["usage:workspace"],
    status: "active",
    schedulingMode: id === "default" ? "count" : "resources",
    defaultLeaseSeconds: 2592000,
    maxLeaseSeconds: 94608000,
  }));
  const nodes = pools.map((p) => ({
    id: p.id + "-node",
    poolId: p.id,
    name: p.id,
    baseUrl: "http://node:8080",
    workspaceRoot: "/workspace",
    status: "active",
    healthStatus: "healthy",
    currentSandboxes: 0,
    updatedAt: 1,
    createdAt: 1,
    maxSandboxes: p.id === "default" ? 1 : null,
    cpuCapacity: 8,
    memoryCapacityMb: 8192,
    diskCapacityGb: 9,
  }));
  const instances = new Map<
    string,
    {
      sandbox_id: string;
      state: string;
      pool_id: string;
      server_id: string;
      expires_at: number;
      provider_sandbox_id: string;
      resources: { cpu: number; memoryMb: number; diskGb: number };
    }
  >();
  const unbound = new Map<
    string,
    {
      provider_sandbox_id: string;
      state: string;
      expires_at: string | null;
      resources: { cpu: number; memoryMb: number; diskGb: number } | null;
      metadata: Record<string, string>;
    }[]
  >();
  const controls = {
    onInspect: undefined as undefined | (() => Promise<void>),
    healthChecks: [] as string[], healthFails: false, runtimeReads: 0,
    runtimeState: "exited", starts: 0, ready: false, failStart: false,
    cleanupCalls: 0,
    inventoryAvailable: true,
    nativeInventoryReads: 0,
    unfilteredBindings: false,
    bindingAvailable: true,
    historyAvailable: true,
    lostHistoryResponse: false,
    beforeCreate: undefined as undefined | ((instanceId: string) => Promise<Response | undefined>),
    beforeRelease: undefined as undefined | ((instanceId: string) => Promise<void>),
  };
  const helpers = new Map<string, {attempt: string; nodeId: string}>();
  const nodeTag = (n: typeof nodes[number]) => `"${new Bun.CryptoHasher("sha256").update(JSON.stringify([n.id,n.poolId,n.baseUrl,n.workspaceRoot])).digest("hex")}"`;
  let cleanup = 202;
  let uncertain = false;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      const p = u.pathname;
      if (p.startsWith("/api/v1/servers/") && p.endsWith("/health-check") && req.method === "POST") {
        const node = nodes.find(n => n.id === p.split("/")[4])!;
        controls.healthChecks.push(node.id);
        if (controls.healthFails) return new Response(null, {status: 503});
        node.healthStatus = "healthy";
        return Response.json(node);
      }
      const binding = instances.get(p.split("/")[4]!);
      if (binding && p.startsWith("/api/v1/sandboxes/")) {
        const prefix = `/api/v1/sandboxes/${binding.sandbox_id}/proxy/v1/sandboxes/${binding.provider_sandbox_id}`;
        if (p === prefix + "/runtime" && controls.runtimeState !== "legacy") {
          controls.runtimeReads++;
          await controls.onInspect?.();
          return Response.json({ id: binding.provider_sandbox_id, state: controls.runtimeState, canStart: controls.runtimeState === "exited" });
        }
        if (p === prefix + "/proxy/3080/__mothership/ready" && req.headers.has("X-Mothership-Relay-Key"))
          return new Response(null, { status: controls.ready ? 204 : 503 });
      }
      if (binding && p === "/api/v2/sandboxes/" + binding.sandbox_id + "/start" && req.method === "POST") {
        controls.starts++;
        if (controls.failStart) return new Response("private", {status: 502});
        controls.runtimeState = "running";
        return Response.json({ ...binding, state: "running", changed: true });
      }
      const native = p.match(/^\/api\/v1\/servers\/([^/]+)\/proxy(\/v1\/sandboxes.*)$/);
      if (native) {
        const n = nodes.find(n => n.id === native[1]);
        if (!n || req.headers.get("if-match") !== nodeTag(n)) return new Response(null, {status: 412});
        const path = native[2]!;
        if (path === "/v1/sandboxes" && req.method === "POST") {
          const body = await req.json();
          const id = crypto.randomUUID();
          helpers.set(id, {attempt: body.metadata["mothership.cleanup_attempt"], nodeId: n.id});
          return Response.json({id});
        }
        if (path === "/v1/sandboxes" && req.method === "GET") {
          const attempt = new URLSearchParams(u.searchParams.get("metadata") ?? "").get("mothership.cleanup_attempt");
          const items = [...helpers].filter(([,h]) => h.attempt === attempt && h.nodeId === n.id).map(([id,h]) => ({id,metadata:{"mothership.cleanup_attempt":h.attempt}}));
          return Response.json({items,pagination:{hasNextPage:false,totalItems:items.length}});
        }
        const id = path.split("/")[3]!;
        const helper = helpers.get(id);
        if (req.method === "POST") {
          controls.cleanupCalls++;
          if (cleanup === 202) return new Response(null,{status:503});
          if (cleanup !== 204) return new Response(null,{status:cleanup});
          return Response.json({attempt_id:helper?.attempt,empty:true});
        }
        if (req.method === "DELETE") { helpers.delete(id); return new Response(null,{status:204}); }
        return new Response(null,{status:helper && cleanup !== 404 ? 200 : 404});
      }
      if (p === "/api/v1/pools" && req.method === "POST") {
        const b = await req.json();
        pools.push({
          id: b.id,
          name: b.name,
          tags: b.tags ?? [],
          status: b.status ?? "active",
          schedulingMode: b.scheduling_mode,
          defaultLeaseSeconds: b.default_lease_seconds,
          maxLeaseSeconds: b.max_lease_seconds,
        });
        return Response.json({});
      }
      if (p === "/api/v1/servers" && req.method === "POST") {
        const b = await req.json();
        nodes.push({
          id: b.id,
          poolId: b.pool_id,
          name: b.name,
          baseUrl: b.base_url,
          workspaceRoot: b.workspace_root,
          healthStatus: "healthy",
          status: b.status ?? "active",
          maxSandboxes: b.max_sandboxes ?? null,
          cpuCapacity: b.cpu_capacity ?? null,
          memoryCapacityMb: b.memory_capacity_mb ?? null,
          diskCapacityGb: b.disk_capacity_gb ?? null,
          currentSandboxes: 0,
          updatedAt: Date.now(),
          createdAt: Date.now(),
        });
        return Response.json({});
      }
      if (req.method === "DELETE" && p.startsWith("/api/v1/")) {
        if (p.includes("/servers/") && [...instances.values()].some(row => row.server_id === p.split("/").at(-1)))
          return new Response(null, { status: 409 });
        const list = p.includes("/servers/") ? nodes : pools;
        const i = list.findIndex((x) => x.id === p.split("/").at(-1));
        if (i >= 0) list.splice(i, 1);
        return new Response(null, { status: 204 });
      }
      if (p.endsWith("/pools")) return Response.json(pools);
      if (p.startsWith("/api/v1/pools/")) return Response.json(pools.find((x) => p.endsWith(x.id)) ?? {});
      if (p.endsWith("/servers"))
        return Response.json(
          nodes.filter((n) => !u.searchParams.has("pool_id") || n.poolId === u.searchParams.get("pool_id")),
        );
      if (p.endsWith("/sandbox-allocations")) {
        const items = [...instances.values()].filter(
          (x) => controls.unfilteredBindings || !u.searchParams.has("server_id") || x.server_id === u.searchParams.get("server_id"),
        );
        return Response.json({ items: items.map((x) => ({ ...x, created_at: 60 })), total: items.length });
      }
      if (p.endsWith("/unbound-sandboxes")) controls.nativeInventoryReads++;
      if (p.endsWith("/unbound-sandboxes") && !controls.inventoryAvailable) return new Response(null, { status: 502 });
      if (p.endsWith("/unbound-sandboxes"))
        return Response.json({ items: unbound.get(p.split("/")[4]!) ?? [], hasNextPage: false });
      if (p.startsWith("/api/v1/servers/") && req.method === "PUT") {
        const node = nodes.find(n => n.id === p.split("/").at(-1))!;
        const body = await req.json();
        if (body.status) node.status = body.status;
        if (body.cpu_capacity) node.cpuCapacity = body.cpu_capacity;
        return Response.json(node);
      }
      if (p.startsWith("/api/v1/servers/")) { const n = nodes.find(n => p.endsWith(n.id)); return Response.json(n ?? {}, {headers: n ? {etag:nodeTag(n)} : {}}); }
      if (p.endsWith("/sandboxes") && req.method === "POST") {
        const b = await req.json();
        const override = await controls.beforeCreate?.(b.sandbox_id);
        if (override) return override;
        if (!nodes.some((n) => n.id === b.server_id)) return Response.json({}, { status: 400 });
        const row = {
          sandbox_id: b.sandbox_id,
          state: uncertain ? "uncertain" : "active",
          server_id: b.server_id,
          pool_id: p.split("/")[4],
          expires_at: Date.now() + b.lease_seconds * 1000,
          provider_sandbox_id: "native-" + b.sandbox_id,
          resources: b.resources,
        };
        instances.set(b.sandbox_id, row);
        return Response.json(row, { status: uncertain ? 202 : 201 });
      }
      if (p.endsWith("/released-history") && req.method === "DELETE") {
        if (!controls.historyAvailable) return new Response(null, { status: 503 });
        const id = p.split("/").at(-2)!;
        const row = instances.get(id), proof = await req.json();
        if (row && (row.state !== "released" || row.pool_id !== proof.pool_id || row.server_id !== proof.server_id || row.provider_sandbox_id !== proof.provider_id))
          return new Response(null, { status: 409 });
        instances.delete(id);
        if (controls.lostHistoryResponse) return new Response(null, { status: 503 });
        return new Response(null, { status: 204 });
      }
      const id = p.split("/").at(-1)!;
      if (p.startsWith("/api/v2/sandboxes/") && instances.has(id)) {
        if (req.method === "DELETE") {
          await controls.beforeRelease?.(id);
          instances.delete(id);
          return new Response(null, { status: 204 });
        }
        if (!controls.bindingAvailable) return Response.json({ error: { code: "NODE_UNAVAILABLE" } }, { status: 502 });
        return Response.json(instances.get(id));
      }
      return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
    },
  });
  const cluster = createCluster({
    url: server.url,
    key: "fixture",
    poolId: "default",
    cpu: 1,
    memoryMb: 1024,
    diskGb: 5,
    relaySecret: "fixture",
  });
  const preferences = createDshResourcePreferences({ db });
  const module = createSandboxesModule({
    onWorkspaceDeleted: (tx, target) => preferences.clear(tx, { ...target, workspaceSource: "cloud" }),
    db,
    identity: f.identity,
    cluster,
    image: "trusted",
    persistent: true,
    poolId: "default",
    nodeId: "default-node",
    images: ["trusted", "trusted:2"],
  });
  const root = "/api/organizations/" + f.scope.organizationId;
  const call = (path: string, method = "GET", body?: unknown, cookie = f.cookie) =>
    f.request(module.plugin, path, { method, body, cookie });
  return {
    ...f,
    preferences,
    db,
    async generation() {
      const members = await (await f.request(f.identity.plugin, root + "/members", { cookie: f.cookie })).json();
      return members.find((m: { id: string }) => m.id === f.scope.memberId)?.generation;
    },
    root,
    call,
    module,
    controls,
    nodes,
    instances,
    unbound,
    async stop() { await server.stop(true); await isolated[Symbol.asyncDispose](); },
    setCleanup: (v: number) => {
      cleanup = v;
    },
    setUncertain: (v: boolean) => {
      uncertain = v;
    },
  };
}

test.skipIf(!database)("offline instance views use matching Cluster bindings without contacting the native inventory", async () => {
  const f = await fixture();
  try {
    const node = f.nodes[0]!;
    node.healthStatus = "unhealthy";
    const binding = { sandbox_id: "valid-binding", pool_id: node.poolId, server_id: node.id, state: "active",
      provider_sandbox_id: "valid-native", expires_at: Date.now() + 60000, resources: { cpu: 1, memoryMb: 1024, diskGb: 5 } };
    f.instances.set(binding.sandbox_id, binding);
    f.instances.set("wrong-pool", { ...binding, sandbox_id: "wrong-pool", pool_id: "tool-default" });
    f.instances.set("wrong-node", { ...binding, sandbox_id: "wrong-node", server_id: "other-node" });
    f.controls.unfilteredBindings = true;
    f.controls.inventoryAvailable = false;
    const response = await f.call("/api/workspace-resources/nodes/" + node.id + "/instances");
    expect(response.status).toBe(200);
    expect((await response.json()).map((instance: {instanceId:string}) => instance.instanceId)).toEqual(["valid-binding"]);
    expect(f.controls.nativeInventoryReads).toBe(0);
  } finally { await f.stop(); }
});

test.skipIf(!database)(
  "platform resources and catalog enforce distinct server-side scopes and protect the default pool",
  async () => {
    const f = await fixture();
    try {
      const cookie = await f.signInMember();
      expect((await f.call("/api/workspace-resources/pools", "GET", undefined, cookie)).status).toBe(403);
      expect((await f.call(f.root + "/workspace-options", "GET", undefined, cookie)).status).toBe(403);
      const options = await (await f.call(f.root + "/workspace-options")).json();
      expect(options.images).toEqual(["trusted", "trusted:2"]);
      expect(options.pools.find((p: { id: string }) => p.id === "default")).toMatchObject({
        mode: "count",
        protected: true,
        capacityCount: 1,
      });
      expect((await f.call("/api/workspace-resources/pools/default", "DELETE")).status).toBe(409);
      expect((await f.call("/api/workspace-resources/nodes/default-node", "PATCH", { active: false })).status).toBe(200);
      expect(
        (
          await f.call("/api/workspace-resources/nodes", "POST", {
            poolId: "default",
            name: "no",
            baseUrl: "http://test",
            workspaceRoot: "/workspace",
            apiKey: "secret",
            maxSandboxes: 1,
          })
        ).status,
      ).toBe(200);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "validated config, node pin, retained disk, restart and confirmed cleanup survive lifecycle transitions",
  async () => {
    const f = await fixture();
    try {
      const path = f.root + "/sandboxes";
      const create = await f.call(path, "POST", {
        memberId: f.scope.memberId,
        poolId: "budget",
        diskGb: 7,
        startNow: true,
      });
      expect(create.status).toBe(200);
      const w = await create.json();
      expect(w).toMatchObject({ state: "ready", nodeId: "budget-node", diskGb: 7, member: { id: f.scope.memberId } });
      const endpoint = path + "/" + w.id;
      for (const patch of [{ diskGb: 6 }, { diskGb: 10 }, { image: "untrusted" }, { poolId: "default" }]) {
        expect((await f.call(endpoint, "PATCH", patch)).ok).toBe(false);
        expect([...f.instances.values()]).toHaveLength(1);
      }
      const old = [...f.instances.keys()][0];
      expect(await (await f.call(endpoint, "PATCH", { image: "trusted:2", diskGb: 8 })).json()).toMatchObject({
        state: "ready",
        image: "trusted:2",
        nodeId: "budget-node",
      });
      expect([...f.instances.keys()][0]).not.toBe(old);
      expect(await (await f.call(endpoint + "/stop", "POST")).json()).toMatchObject({ state: "stopped" });
      expect(await (await f.call("/api/workspace-resources/pools/budget/nodes")).json()).toMatchObject([{ reservedDiskGb: 8 }]);
      expect((await f.call("/api/workspace-resources/nodes/budget-node", "PATCH", { baseUrl: "http://different" })).status).toBe(
        409,
      );
      expect((await f.call("/api/workspace-resources/nodes/budget-node", "PATCH", { diskCapacityGb: 7 })).status).toBe(409);
      expect((await f.call("/api/workspace-resources/nodes/budget-node", "DELETE")).status).toBe(409);
      expect((await f.call(endpoint, "DELETE")).status).toBe(202);
      f.setCleanup(404);
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject([{ operation: "delete", error: expect.any(String) }]);
      expect((await f.call(endpoint + "/start", "POST")).status).toBe(409);
      f.setCleanup(204);
      await f.call(endpoint + "/retry", "POST");
      expect(await (await f.call(path)).json()).toEqual([]);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "removed members lose access, can rejoin at their original ID, and the sole administrator is protected",
  async () => {
    const f = await fixture();
    try {
      const cookie = await f.signInMember();
      const member = (await (await f.request(f.identity.plugin, f.root + "/members", { cookie: f.cookie })).json())[0];
      const path = f.root + "/members/" + member.id;
      const manage = (method: string, body: unknown, auth = f.cookie) =>
        f.request(f.identity.plugin, path, { method, body, cookie: auth });
      expect((await manage("DELETE", { workspace: "retain" })).status).toBe(422);
      expect((await manage("DELETE", { generation: member.generation, workspace: "retain" }, cookie)).status).toBe(403);
      expect((await manage("PATCH", { role: "admin" })).status).toBe(200);
      expect((await manage("DELETE", { generation: member.generation, workspace: "delete" })).status).toBe(409);
      expect((await manage("PATCH", { active: false })).status).toBe(409);
      const second = await (
        await f.request(f.identity.plugin, f.root + "/invitations", {
          cookie: f.cookie,
          body: { email: "admin-" + crypto.randomUUID() + "@example.test", role: "admin" },
        })
      ).json();
      await f.request(f.identity.plugin, "/api/invitations/accept", {
        body: { token: second.token, name: "Admin", password: "isolated-password" },
      });
      expect((await manage("PATCH", { active: false })).status).toBe(200);
      const inviteMember = () =>
        f.request(f.identity.plugin, f.root + "/invitations", {
          cookie: f.cookie,
          body: { email: member.email, role: "member" },
        });
      expect((await inviteMember()).status).toBe(409);
      expect((await manage("PATCH", { active: true })).status).toBe(200);
      const pathNew = f.root + "/sandboxes";
      const previous = await (await f.call(pathNew, "POST", { memberId: member.id })).json();
      expect(previous.id).toBeString();
      const old = { generation: member.generation, workspace: "delete" };
      expect((await manage("DELETE", old)).status).toBe(200);
      expect((await manage("DELETE", old)).status).toBe(404);
      f.setCleanup(204);
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(pathNew)).json()).toEqual([]);
      expect(await f.identity.membership(f.scope.organizationId, member.userId)).toBeNull();
      const users = await (await f.request(f.identity.plugin, "/api/users", { cookie: f.cookie })).json();
      expect(users.find((u: { id: string }) => u.id === member.userId).organizations).toEqual([]);
      const inv = await (await inviteMember()).json();
      const [joined, repeated] = await Promise.all([
        f.request(f.identity.plugin, "/api/invitations/accept", { cookie, body: { token: inv.token } }), manage("DELETE", old),
      ]);
      expect(await joined.json()).toMatchObject({ id: member.id, active: true });
      expect([404, 409]).toContain(repeated.status);
      expect(await f.generation()).not.toBe(member.generation);
      const fresh = await (await f.call(pathNew, "POST", { memberId: member.id })).json();
      expect(fresh.id).not.toBe(previous.id);
      expect((await manage("DELETE", old)).status).toBe(409);
      expect(await (await f.call(pathNew)).json()).toMatchObject([{ id: fresh.id, operation: null }]);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "membership revocation and workspace intent roll back together, rejoining retains a stopped workspace",
  async () => {
    let abort = false;
    const f = await fixture(async (...args) => {
      await planMemberWorkspaces(...args);
      if (abort) throw new Error("isolated transaction abort");
    });
    try {
      const path = f.root + "/sandboxes";
      const workspace = await (await f.call(path, "POST", { memberId: f.scope.memberId, startNow: true })).json();
      const cookie = await f.signInMember();
      const member = workspace.member;
      const edit = (method: string, body: unknown) =>
        f.request(f.identity.plugin, f.root + "/members/" + member.id, { cookie: f.cookie, method, body });
      abort = true;
      expect((await edit("PATCH", { active: false })).ok).toBe(false);
      expect(await f.identity.activeMember(f.scope.organizationId, member.id)).toBeTruthy();
      expect((await (await f.call(path + "/" + workspace.id)).json()).operation).toBeNull();
      abort = false;
      const generation = await f.generation();
      expect((await edit("DELETE", { generation, workspace: "retain" })).status).toBe(200);
      expect(await f.module.service.runtimeScope([...f.instances.keys()][0]!)).toBeNull();
      expect(await (await f.call(path + "/" + workspace.id)).json()).toMatchObject({
        operation: "retain",
        retained: true,
      });
      const invite = await (
        await f.request(f.identity.plugin, f.root + "/invitations", {
          cookie: f.cookie,
          body: { email: member.email, role: "member" },
        })
      ).json();
      expect(
        await (
          await f.request(f.identity.plugin, "/api/invitations/accept", { cookie, body: { token: invite.token } })
        ).json(),
      ).toMatchObject({ id: member.id });
      expect((await edit("DELETE", { generation, workspace: "delete" })).status).toBe(409);
      expect((await f.call(path + "/" + workspace.id + "/start", "POST")).status).toBe(409);
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path + "/" + workspace.id + "/start", "POST")).json()).toMatchObject({
        id: workspace.id,
        state: "ready",
        retained: false,
      });
      expect((await edit("DELETE", { generation: await f.generation(), workspace: "delete" })).status).toBe(200);
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject([{ operation: "delete", member: { active: false } }]);
      f.setCleanup(204);
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toEqual([]);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "uncertain first starts wait for the original allocation before a revocation can destroy data",
  async () => {
    const f = await fixture();
    try {
      f.setUncertain(true);
      const p = f.root + "/sandboxes";
      const created = await f.call(p, "POST", { memberId: f.scope.memberId, startNow: true });
      expect(created.status).toBe(202);
      const w = await created.json();
      const entry = [...f.instances.values()][0]!;
      expect(entry.state).toBe("uncertain");
      f.instances.clear();
      const deleted = await f.request(f.identity.plugin, f.root + "/members/" + f.scope.memberId, {
        cookie: f.cookie,
        method: "DELETE",
        body: { generation: await f.generation(), workspace: "delete" },
      });
      expect(deleted.status).toBe(200);
      f.setCleanup(204);
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(p)).json()).toMatchObject([
        { id: w.id, operation: "delete", error: expect.any(String) },
      ]);
      f.instances.set(entry.sandbox_id, { ...entry, state: "active" });
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(p)).json()).toEqual([]);
      expect(f.instances.size).toBe(0);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "a failed native restart keeps the last applied configuration until the retry is confirmed",
  async () => {
    const f = await fixture();
    try {
      const p = f.root + "/sandboxes";
      const w = await (
        await f.call(p, "POST", { memberId: f.scope.memberId, poolId: "budget", diskGb: 5, startNow: true })
      ).json();
      // Inspect the old Host while the real restart intent is committed and Cluster still owns its instance.
      const oldInstance = [...f.instances.keys()][0]!;
      const resolve = pluginRuntimeIdentity("fixture", f.module.service);
      const hostRequest = (id: string) =>
        new Request("http://localhost", {
          headers: { authorization: "Bearer " + resourceKey("fixture", id) },
        });
      let releaseVerdict: unknown;
      f.controls.beforeRelease = async (id) => {
        releaseVerdict = await resolve(hostRequest(id)).catch((error: Error) => error.message);
      };
      f.setUncertain(true);
      const path = p + "/" + w.id;
      expect(await (await f.call(path, "PATCH", { image: "trusted:2", diskGb: 8 })).json()).toMatchObject({
        image: "trusted",
        diskGb: 5,
        operation: "restart",
        pendingConfig: { image: "trusted:2", diskGb: 8 },
      });
      expect(releaseVerdict).toBe("Runtime identity not ready");
      expect(await resolve(hostRequest(oldInstance))).toBe("denied"); // The old credential now has no binding projection.
      expect(await (await f.call("/api/workspace-resources/pools/budget/nodes")).json()).toMatchObject([{ reservedDiskGb: 8 }]);
      const b = [...f.instances.values()][0]!;
      f.instances.set(b.sandbox_id, { ...b, state: "active" });
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject({
        image: "trusted:2",
        diskGb: 8,
        state: "ready",
        pendingConfig: null,
      });
      expect(await resolve(hostRequest(b.sandbox_id))).toMatchObject({ workspaceId: w.id, instanceId: b.sandbox_id });
      f.setCleanup(204);
      await f.call(path, "DELETE");
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "expiry releases the original instance and requires an explicit lease extension; incomplete storage configuration remains protected",
  async () => {
    const f = await fixture();
    const { sandbox } = await import("@mothership/sandboxes/db");
    const { eq } = await import("drizzle-orm");
    try {
      const p = f.root + "/sandboxes";
      const w = await (await f.call(p, "POST", { memberId: f.scope.memberId, startNow: true })).json();
      const path = p + "/" + w.id;
      const cookie = await f.signInMember();
      expect((await f.call(path + "/stop", "POST", undefined, cookie)).status).toBe(403);
      expect((await f.call(path, "DELETE", undefined, cookie)).status).toBe(403);
      const foreign = await (
        await f.request(f.identity.plugin, "/api/organizations", { cookie: f.cookie, body: { name: "Other tenant" } })
      ).json();
      expect(
        (await f.call("/api/organizations/" + foreign.id + "/sandboxes/" + w.id + "/restart", "POST")).status,
      ).toBe(404);
      await f.db
        .update(sandbox)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(sandbox.id, w.id));
      await f.module.service.reconcileSuspensions();
      expect(f.instances.size).toBe(0);
      expect(await (await f.call(path)).json()).toMatchObject({ state: "expired", nodeId: "default-node" });
      expect((await f.call(path + "/start", "POST")).status).toBe(409);
      await f.call(path, "PATCH", { expiresAt: new Date(Date.now() + 86400000).toISOString() });
      expect(await (await f.call(path + "/start", "POST")).json()).toMatchObject({ state: "ready" });
      await f.db
        .update(sandbox)
        .set({ persistent: false, nodeId: null, nodeRoot: null, nodeTarget: null, poolId: null })
        .where(eq(sandbox.id, w.id));
      expect(await (await f.call(path)).json()).toMatchObject({
        state: "ready",
        error: null,
        actions: { edit: false, remove: false },
      });
      expect((await f.call(path + "/stop", "POST")).status).toBe(409);
      expect((await f.call(path + "/restart", "POST")).status).toBe(409);
      expect(await (await f.call(path)).json()).toMatchObject({ state: "ready", error: null });
      const before = [...f.instances.keys()];
      await f.request(f.identity.plugin, f.root + "/members/" + f.scope.memberId, {
        cookie: f.cookie,
        method: "PATCH",
        body: { active: false },
      });
      await f.module.service.reconcileSuspensions();
      expect([...f.instances.keys()]).toEqual(before);
      expect(await (await f.call(path)).json()).toMatchObject({
        persistent: false,
        nodeId: null,
        error: expect.stringContaining("配置"),
      });
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "an earlier native expiry blocks a new instance until the administrator extends the workspace",
  async () => {
    const f = await fixture();
    try {
      const p = f.root + "/sandboxes";
      const w = await (await f.call(p, "POST", { memberId: f.scope.memberId, startNow: true })).json();
      const native = [...f.instances.values()][0]!;
      f.instances.set(native.sandbox_id, { ...native, state: "expired" });
      await f.module.service.reconcileSuspensions();
      const path = p + "/" + w.id;
      expect(await (await f.call(path)).json()).toMatchObject({ state: "expired" });
      expect((await f.call(path + "/start", "POST")).status).toBe(409);
      expect((await f.call(path, "PATCH", { cpu: 2 })).ok).toBe(false);
      f.setCleanup(204);
      await f.call(path, "DELETE");
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "resource budgets account for unassociated instances and off-platform secrets stay out of instance and node views",
  async () => {
    const f = await fixture();
    try {
      const pool = await (
        await f.call("/api/workspace-resources/pools", "POST", {
          name: "Resource budget",
          mode: "resources",
          defaultLeaseSeconds: 1000,
          maxLeaseSeconds: 10000,
        })
      ).json();
      expect(pool).toMatchObject({ name: "Resource budget", mode: "resources", protected: false });
      const nodeBody = {
        name: "Node",
        poolId: pool.id,
        workspaceRoot: "/workspace",
        baseUrl: "http://node",
        apiKey: "private-key",
        cpuCapacity: 4,
        memoryCapacityMb: 4096,
        diskCapacityGb: 10,
      };
      for (const patch of [
        { workspaceRoot: "/../outside" },
        { baseUrl: "http://user:password@node" },
        { apiKey: "" },
        { maxSandboxes: 1 },
      ])
        expect((await f.call("/api/workspace-resources/nodes", "POST", { ...nodeBody, ...patch })).ok).toBe(false);
      const n = await (await f.call("/api/workspace-resources/nodes", "POST", nodeBody)).json();
      expect(n).toMatchObject({ poolId: pool.id, capacity: { cpu: 4, memoryMb: 4096, diskGb: 10 } });
      expect(JSON.stringify(n)).not.toContain("private-key");
      f.unbound.set(n.id, [
        {
          provider_sandbox_id: "outside",
          state: "Running",
          expires_at: null,
          resources: { cpu: 1, memoryMb: 1024, diskGb: 4 },
          metadata: { secret: "native-private-value" },
        },
      ]);
      const inventory = await (await f.call("/api/workspace-resources/nodes/" + n.id + "/instances")).json();
      expect(inventory).toEqual([]);
      expect(JSON.stringify(inventory)).not.toContain("native-private-value");
      expect((await f.call("/api/workspace-resources/nodes/" + n.id, "DELETE")).status).toBe(409);
      const p = f.root + "/sandboxes";
      const create = (diskGb: number) => f.call(p, "POST", { memberId: f.scope.memberId, poolId: pool.id, diskGb });
      expect((await create(7)).status).toBe(409);
      const w = await (await create(6)).json();
      expect(w.nodeId).toBe(n.id);
      expect(await (await f.call("/api/workspace-resources/pools/" + pool.id + "/nodes")).json()).toMatchObject([
        { reservedDiskGb: 10, allocated: { diskGb: 4 } },
      ]);
      expect((await f.call("/api/workspace-resources/pools/" + pool.id, "DELETE")).status).toBe(409);
      f.setCleanup(204);
      await f.call(p + "/" + w.id, "DELETE");
      f.unbound.clear();
      expect((await f.call("/api/workspace-resources/nodes/" + n.id, "DELETE")).status).toBe(204);
      expect((await f.call("/api/workspace-resources/pools/" + pool.id, "DELETE")).status).toBe(204);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "incomplete storage configuration rejects lifecycle operations without inferring a former location",
  async () => {
    const f = await fixture();
    const { sandbox } = await import("@mothership/sandboxes/db");
    const { eq } = await import("drizzle-orm");
    try {
      const p = f.root + "/sandboxes";
      const w = await (await f.call(p, "POST", { memberId: f.scope.memberId, startNow: true })).json();
      await f.db.update(sandbox).set({ persistent: false, poolId: null, nodeId: null, nodeRoot: null, nodeTarget: null }).where(eq(sandbox.id, w.id));
      const path = p + "/" + w.id;
      for (const op of ["start", "stop", "restart", "retry"]) expect((await f.call(path + "/" + op, "POST")).status).toBe(409);
      expect((await f.call(path, "DELETE")).status).toBe(409);
      expect((await f.call(path, "PATCH", { cpu: 2 })).status).toBe(409);
      const current = await (await f.call(path)).json();
      expect(current).toMatchObject({ operation: null, nodeId: null, actions: { edit: false, remove: false } });
      expect(current).not.toHaveProperty("migrationRequired");
      expect(f.instances.size).toBe(1);
      expect(f.controls.cleanupCalls).toBe(0);
    } finally { await f.stop(); }
  },
);
test.skipIf(!database)(
  "a stopped workspace can extend its lease while other instances occupy the original count slot",
  async () => {
    const f = await fixture();
    try {
      const path = f.root + "/sandboxes";
      const w = await (await f.call(path, "POST", { memberId: f.scope.memberId, startNow: true })).json();
      await f.call(path + "/" + w.id + "/stop", "POST");
      f.unbound.set(w.nodeId, [
        { provider_sandbox_id: "external", state: "Running", expires_at: null, resources: null, metadata: {} },
      ]);
      const until = new Date(Date.now() + 86400000).toISOString();
      expect(await (await f.call(path + "/" + w.id, "PATCH", { expiresAt: until })).json()).toMatchObject({
        state: "stopped",
        expiresAt: until,
      });
      expect((await f.call(path + "/" + w.id + "/start", "POST")).status).toBe(409);
      f.setCleanup(204);
      await f.call(path + "/" + w.id, "DELETE");
    } finally {
      await f.stop();
    }
  },
);

/** Independent node IDs keep each interrupted lifecycle and its reservations in its own fixture. */
async function interruptedLifecycle() {
  const f = await fixture();
  for (const node of f.nodes) node.id = crypto.randomUUID();
  const paths = f.root + "/sandboxes";
  const assign = async (startNow = true) =>
    (await f.call(paths, "POST", { memberId: f.scope.memberId, startNow })).json();
  return { ...f, paths, assign };
}


test.skipIf(!database)("review: stop and retain preserve early native expiry until an explicit renewal", async () => {
  const f = await interruptedLifecycle();
  try {
    const w = await f.assign(),
      path = f.paths + "/" + w.id,
      b = [...f.instances.values()][0]!;
    f.instances.set(b.sandbox_id, { ...b, state: "expired" });
    await f.module.service.reconcileSuspensions();
    expect(await (await f.call(path + "/stop", "POST")).json()).toMatchObject({ state: "expired" });
    expect((await f.call(path + "/start", "POST")).status).toBe(409);
    await f.call(path, "PATCH", { expiresAt: new Date(Date.now() + 86400000).toISOString() });
    expect(await (await f.call(path + "/start", "POST")).json()).toMatchObject({ state: "ready" });
    const running = [...f.instances.values()][0]!;
    f.instances.set(running.sandbox_id, { ...running, state: "expired" });
    const removed = await f.request(f.identity.plugin, f.root + "/members/" + f.scope.memberId, {
      cookie: f.cookie,
      method: "DELETE",
      body: { generation: await f.generation(), workspace: "retain" },
    });
    expect(removed.status).toBe(200);
    await f.module.service.reconcileSuspensions();
    expect(await (await f.call(path)).json()).toMatchObject({ state: "expired", retained: true, operation: null });
  } finally {
    await f.stop();
  }
});

test.skipIf(!database)(
  "review: native deadline blocks start, restart and config replacement before the worker runs",
  async () => {
    const f = await interruptedLifecycle();
    const { sandbox } = await import("@mothership/sandboxes/db");
    const { eq } = await import("drizzle-orm");
    try {
      const w = await f.assign(),
        path = f.paths + "/" + w.id;
      await f.db
        .update(sandbox)
        .set({ nativeExpiresAt: new Date(Date.now() - 5000) })
        .where(eq(sandbox.id, w.id));
      const before = [...f.instances.keys()];
      for (const action of ["start", "restart"]) expect((await f.call(path + "/" + action, "POST")).status).toBe(409);
      expect((await f.call(path, "PATCH", { cpu: 2 })).status).toBe(409);
      expect([...f.instances.keys()]).toEqual(before);
      expect(
        await (
          await f.call(path, "PATCH", { cpu: 2, expiresAt: new Date(Date.now() + 86400000).toISOString() })
        ).json(),
      ).toMatchObject({ state: "ready", cpu: 2, operation: null });
    } finally {
      await f.stop();
    }
  },
);

const rejected = () => Response.json({ error: { code: "NO_CAPACITY" } }, { status: 409 });

test.skipIf(!database).each(["default", "budget"])("final review: known rejection frees compute and retry reacquires admission in %s", async poolId => {
  const f = await interruptedLifecycle();
  try {
    const node = f.nodes.find(node => node.poolId === poolId)!;
    node.cpuCapacity = 1;
    const assign = (memberId: string) => f.call(f.paths, "POST", { memberId, poolId, diskGb: 2, startNow: true });
    f.controls.beforeCreate = async () => rejected();
    const first = await (await assign(f.scope.memberId)).json();
    expect(first).toMatchObject({ state: "failed", actions: { edit: true } });
    const usage = async () => (await (await f.call(`/api/workspace-resources/pools/${poolId}/nodes`)).json())[0];
    expect(await usage()).toMatchObject({ allocatedCount: 0, ...(poolId === "budget" ? { allocated: { cpu: 0, memoryMb: 0 }, reservedDiskGb: 2 } : {}) });
    const invite = await (await f.request(f.identity.plugin, f.root + "/invitations", { cookie: f.cookie, body: { email: crypto.randomUUID()+"@example.test", role: "member" } })).json();
    const second = await (await f.request(f.identity.plugin, "/api/invitations/accept", { body: { token: invite.token, name: "Second", password: "isolated-password" } })).json();
    f.controls.beforeCreate = undefined;
    expect(await (await assign(second.id)).json()).toMatchObject({ state: "ready" });
    expect(await (await f.call(`${f.paths}/${first.id}/retry`, "POST")).json()).toMatchObject({ state: "failed", error: expect.any(String) });
    expect(await usage()).toMatchObject({ allocatedCount: 1 });
    expect(f.instances.size).toBe(1);
  } finally { await f.stop(); }
});

test.skipIf(!database)("final review: decimal CPU fits exactly, supports matching shrink, paused node drains", async () => {
  const f = await interruptedLifecycle();
  try {
    const node = f.nodes[1]!;
    node.cpuCapacity = 0.3;
    f.unbound.set(node.id, [{ provider_sandbox_id: "external", state: "Running", expires_at: null, metadata: {}, resources: { cpu: 0.1, memoryMb: 10, diskGb: 1 } }]);
    const w = await (await f.call(f.paths, "POST", { memberId: f.scope.memberId, poolId: node.poolId, cpu: 0.2, startNow: true })).json();
    expect(w.state).toBe("ready");
    const path = "/api/workspace-resources/nodes/" + node.id;
    expect(await (await f.call(path, "PATCH", { cpuCapacity: 0.3 })).json()).toMatchObject({ allocated: { cpu: 0.3 } });
    expect((await f.call(path, "PATCH", { cpuCapacity: 0.29 })).status).toBe(409);
    expect(await (await f.call(path, "PATCH", { active: false })).json()).toMatchObject({ active: false, allocatedCount: 2 });
    expect(node.status).toBe("draining");
    expect(await (await f.call(`${f.paths}/${w.id}/stop`, "POST")).json()).toMatchObject({ state: "stopped" });
    expect((await f.call(`${f.paths}/${w.id}/start`, "POST")).status).toBe(409);
    f.setCleanup(204);
    expect((await f.call(`${f.paths}/${w.id}`, "DELETE")).status).toBe(204);
  } finally { await f.stop(); }
});

test.skipIf(!database)("residual: repeated platform pause preserves hard-disabled nodes", async () => {
  const f = await interruptedLifecycle();
  try {
    const node = f.nodes[1]!;
    node.status = "disabled";
    const pause = (active: boolean) => f.call("/api/workspace-resources/nodes/" + node.id, "PATCH", { active });
    for (let replay = 0; replay < 2; replay++) {
      expect(await (await pause(false)).json()).toMatchObject({ active: false });
      expect(node.status).toBe("disabled");
    }
    expect(await (await pause(true)).json()).toMatchObject({ active: true });
    expect(node.status).toBe("active");
  } finally { await f.stop(); }
});

test.skipIf(!database)("residual: expiry before first release receipt allows renewal while history is unavailable", async () => {
  const f = await interruptedLifecycle();
  const { sandbox } = await import("@mothership/sandboxes/db"), { eq } = await import("drizzle-orm");
  try {
    const w = await f.assign(), path = f.paths + "/" + w.id;
    const original = [...f.instances.values()][0]!;
    const proof = { instanceId: original.sandbox_id, providerId: original.provider_sandbox_id, poolId: w.poolId, nodeId: w.nodeId };
    const saved = async () => (await f.db.select().from(sandbox).where(eq(sandbox.id, w.id)))[0];
    await f.db.update(sandbox).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sandbox.id, w.id));
    original.state = "released";
    f.controls.historyAvailable = false;
    for (let scan = 0; scan < 2; scan++) {
      await f.module.service.reconcileSuspensions();
      expect(await saved()).toMatchObject({ state: "expired", operation: null, instanceId: null, releasedHistory: proof });
    }
    const renewal = await f.call(path, "PATCH", { expiresAt: new Date(Date.now()+86400000).toISOString() });
    expect(await renewal.json()).toMatchObject({ state: "stopped", operation: null });
    expect(await saved()).toMatchObject({ instanceId: null, releasedHistory: proof });
    expect((await f.call(path + "/start", "POST")).status).toBe(202);
    expect(await saved()).toMatchObject({ instanceId: null, releasedHistory: proof });
    expect([...f.instances.keys()]).toEqual([original.sandbox_id]);
    f.controls.historyAvailable = true;
    await f.module.service.reconcileSuspensions();
    expect(await saved()).toMatchObject({ state: "ready", operation: null, releasedHistory: null });
    expect(f.instances.size).toBe(1);
    expect(f.instances.has(original.sandbox_id)).toBe(false);
  } finally { await f.stop(); }
});

test.skipIf(!database)("final review: platform pause writes draining even with a live binding", async () => {
  const f = await interruptedLifecycle();
  try {
    const node = f.nodes[1]!;
    const w = await (await f.call(f.paths, "POST", { memberId: f.scope.memberId, poolId: node.poolId, startNow: true })).json();
    expect(w.state).toBe("ready");
    expect(await (await f.call("/api/workspace-resources/nodes/" + node.id, "PATCH", { active: false })).json()).toMatchObject({ active: false, allocatedCount: 1 });
    expect(node.status).toBe("draining");
    expect(await (await f.call(f.paths + "/" + w.id)).json()).toMatchObject({ state: "ready", operation: null });
  } finally { await f.stop(); }
});

test.skipIf(!database)("final review: withdrawn image blocks fresh, staged and unknown launches without destroying the running instance", async () => {
  const f = await interruptedLifecycle();
  const { sandbox } = await import("@mothership/sandboxes/db"), { eq } = await import("drizzle-orm");
  try {
    const w = await f.assign(false), path = f.paths + "/" + w.id;
    const seed = (patch: Partial<typeof sandbox.$inferInsert>) => f.db.update(sandbox).set(patch).where(eq(sandbox.id, w.id));
    let posts = 0;
    f.controls.beforeCreate = async () => { posts++; return undefined; };
    await seed({ image: "withdrawn" });
    expect((await f.call(path + "/start", "POST")).status).toBe(409);
    expect(posts).toBe(0);
    await f.call(path, "PATCH", { image: "trusted" });
    await f.call(path + "/start", "POST");
    const running = [...f.instances.keys()][0]!;
    await seed({ image: "withdrawn" });
    expect((await f.call(path + "/restart", "POST")).status).toBe(409);
    await seed({ image: "trusted", operation: "restart", pendingConfig: { image: "withdrawn", cpu: 1, memoryMb: 1024, diskGb: 5, expiresAt: w.expiresAt } });
    await f.module.service.reconcileSuspensions();
    expect([...f.instances.keys()]).toEqual([running]);
    expect(await (await f.call(path)).json()).toMatchObject({ actions: { edit: true }, error: expect.stringContaining("可信目录") });
    expect(await (await f.call(path, "PATCH", { image: "trusted:2" })).json()).toMatchObject({ image: "trusted:2", state: "ready", operation: null });
    expect(f.instances.has(running)).toBe(false);
    await f.call(path + "/stop", "POST");
    const unknown = crypto.randomUUID();
    await seed({ state: "starting", operation: "start", instanceId: unknown, createPending: true, createLeaseSeconds: 300, image: "withdrawn" });
    await f.call(path + "/retry", "POST");
    expect(posts).toBe(2);
    const [saved] = await f.db.select().from(sandbox).where(eq(sandbox.id, w.id));
    expect(saved).toMatchObject({ instanceId: unknown, createPending: true, error: expect.stringContaining("可信目录") });
  } finally { await f.stop(); }
});

test.skipIf(!database)("final review: durable released history survives a lost DELETE reply, unlocks data cleanup and node removal", async () => {
  const f = await interruptedLifecycle();
  const { sandbox } = await import("@mothership/sandboxes/db"), { eq } = await import("drizzle-orm");
  try {
    const w = await (await f.call(f.paths, "POST", { memberId: f.scope.memberId, poolId: "budget", startNow: true })).json(), path = f.paths + "/" + w.id;
    const target = { ...f.scope, workspaceSource: "cloud" as const, workspaceId: w.id };
    await f.preferences.set(target, crypto.randomUUID(), false, 0, async () => true);
    const binding = [...f.instances.values()][0]!;
    const saved = async () => (await f.db.select().from(sandbox).where(eq(sandbox.id, w.id)))[0];
    await f.db.update(sandbox).set({ state: "stopped" }).where(eq(sandbox.id, w.id));
    binding.state = "released";
    f.controls.historyAvailable = false;
    await f.module.service.reconcileSuspensions();
    expect(await saved()).toMatchObject({ releasedHistory: { instanceId: binding.sandbox_id, providerId: binding.provider_sandbox_id, poolId: "budget", nodeId: w.nodeId }, instanceId: null });
    expect(f.instances.has(binding.sandbox_id)).toBe(true);
    await f.db.update(sandbox).set({ nativeExpiresAt: new Date(Date.now() - 1000) }).where(eq(sandbox.id, w.id));
    f.nodes[1]!.healthStatus = "unhealthy";
    await f.module.service.reconcileSuspensions();
    expect(await saved()).toMatchObject({ state: "expired", operation: null, releasedHistory: { instanceId: binding.sandbox_id } });
    expect((await f.call(path, "PATCH", { expiresAt: new Date(Date.now()+86400000).toISOString() })).status).toBe(200);
    f.nodes[1]!.healthStatus = "healthy";
    f.setCleanup(204);
    expect((await f.call(path, "DELETE")).status).toBe(202);
    expect(f.controls.cleanupCalls).toBe(0);
    f.controls.historyAvailable = true;
    f.controls.lostHistoryResponse = true;
    expect((await f.call(path + "/retry", "POST")).status).toBe(202);
    expect(f.instances.has(binding.sandbox_id)).toBe(false);
    expect((await saved())?.releasedHistory?.instanceId).toBe(binding.sandbox_id);
    f.controls.lostHistoryResponse = false;
    expect((await f.preferences.list(target)).size).toBe(1);
    expect((await f.call(path + "/retry", "POST")).status).toBe(204);
    expect((await f.preferences.list(target)).size).toBe(0);
    expect(f.controls.cleanupCalls).toBe(1);
    expect((await f.call("/api/workspace-resources/nodes/" + w.nodeId, "DELETE")).status).toBe(204);
  } finally { await f.stop(); }
});

test.skipIf(!database)(
  "contract review: disabled organization remains readable with neither admin action",
  async () => {
    const f = await interruptedLifecycle();
    try {
      const w = await f.assign(false),
        path = f.paths + "/" + w.id;
      expect(w.actions).toEqual({ edit: true, remove: true });
      expect(
        (await f.request(f.identity.plugin, f.root, { cookie: f.cookie, method: "PATCH", body: { active: false } }))
          .status,
      ).toBe(200);
      const list = await f.call(f.paths);
      expect(list.status).toBe(200);
      expect((await f.call(path, "PATCH", { cpu: 2 })).status).toBe(409);
      expect((await f.call(path, "DELETE")).status).toBe(409);
      expect(await list.json()).toMatchObject([
        { id: w.id, member: { active: true }, actions: { edit: false, remove: false } },
      ]);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "contract review: confirmed release permits local expiry and explicit renewal offline",
  async () => {
    const f = await interruptedLifecycle();
    const { sandbox } = await import("@mothership/sandboxes/db"),
      { eq } = await import("drizzle-orm");
    try {
      const w = await f.assign(),
        path = f.paths + "/" + w.id;
      const binding = [...f.instances.values()][0]!;
      binding.state = "released";
      binding.pool_id = "wrong-pool";
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject({ state: "ready" });
      binding.pool_id = w.poolId;
      const provider = binding.provider_sandbox_id;
      binding.provider_sandbox_id = "different-provider";
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject({ state: "ready" });
      binding.provider_sandbox_id = provider;
      binding.expires_at = Date.now() + 300_000;
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject({ state: "stopped", operation: null });
      expect(f.instances.has(binding.sandbox_id)).toBe(false);
      const [row] = await f.db.select().from(sandbox).where(eq(sandbox.id, w.id));
      expect(row).toMatchObject({
        instanceId: null,
        providerId: null,
        nativeExpiresAt: new Date(binding.expires_at),
        nodeId: w.nodeId,
      });
      await f.db
        .update(sandbox)
        .set({ nativeExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(sandbox.id, w.id));
      f.controls.bindingAvailable = false;
      f.nodes[0]!.healthStatus = "unhealthy";
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject({
        state: "expired",
        operation: null,
        actions: { edit: true },
      });
      expect((await f.call(path + "/start", "POST")).status).toBe(409);
      const end = new Date(Date.now() + 86400000).toISOString();
      expect(await (await f.call(path, "PATCH", { expiresAt: end })).json()).toMatchObject({
        state: "stopped",
        operation: null,
        expiresAt: end,
      });
      expect([...f.instances.keys()]).toEqual([]);
      expect(f.controls.cleanupCalls).toBe(0);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "contract: failed restart allows candidate edits only after the create outcome is known",
  async () => {
    const f = await interruptedLifecycle();
    try {
      const workspace = await f.assign(),
        path = f.paths + "/" + workspace.id;
      f.controls.beforeCreate = async () => new Response(null, { status: 503 });
      const pending = await (await f.call(path, "PATCH", { image: "trusted:2", cpu: 3 })).json();
      expect(pending).toMatchObject({
        actions: { edit: false, remove: false },
        operation: "restart",
        pendingConfig: { image: "trusted:2", cpu: 3 },
      });
      expect((await f.call(path, "PATCH", { cpu: 2 })).status).toBe(409);
      expect((await f.call(path, "DELETE")).status).toBe(409);
      expect(f.controls.cleanupCalls).toBe(0);
      f.controls.beforeCreate = async () => rejected();
      const failed = await (await f.call(path + "/retry", "POST")).json();
      expect(failed).toMatchObject({
        actions: { edit: true, remove: true },
        operation: "restart",
        state: "failed",
        image: "trusted",
        pendingConfig: { image: "trusted:2", cpu: 3 },
      });
      const cookie = await f.signInMember();
      expect((await f.call(path, "PATCH", { cpu: 2 }, cookie)).status).toBe(403);
      expect((await f.call(path, "DELETE", undefined, cookie)).status).toBe(403);
      expect(await (await f.call(path, "PATCH", { cpu: 2 })).json()).toMatchObject({
        operation: null,
        image: "trusted:2",
        cpu: 2,
      });
    } finally {
      await f.stop();
    }
  },
);


test.skipIf(!database)("contract: scheduler refusal identifies initial pool versus original data node", async () => {
  const f = await interruptedLifecycle();
  try {
    f.controls.inventoryAvailable = false;
    const initial = await f.call(f.paths, "POST", { memberId: f.scope.memberId, poolId: "budget" });
    expect(initial.status).toBe(409);
    expect(await initial.json()).toMatchObject({ code: "NO_ELIGIBLE_NODE", error: expect.stringContaining("资源池") });
    f.controls.inventoryAvailable = true;
    const w = await f.assign(false);
    f.nodes[0]!.healthStatus = "unhealthy";
    const pinned = await f.call(f.paths + "/" + w.id + "/start", "POST");
    expect(pinned.status).toBe(409);
    expect(await pinned.json()).toMatchObject({
      code: "NO_ELIGIBLE_NODE",
      error: expect.stringContaining("原数据节点"),
    });
    expect(f.instances.size).toBe(0);
  } finally {
    await f.stop();
  }
});

test.skipIf(!database)(
  "contract: resource pool inventory aggregates every node independently of known counts",
  async () => {
    const f = await interruptedLifecycle();
    try {
      const node = f.nodes[1]!,
        other = { ...node, id: crypto.randomUUID() };
      f.nodes.push(other);
      const known = {
        provider_sandbox_id: "known",
        state: "running",
        expires_at: null,
        resources: { cpu: 2, memoryMb: 512, diskGb: 3 },
        metadata: {},
      };
      f.unbound.set(node.id, [known]);
      const pools = () => f.call("/api/workspace-resources/pools").then((r) => r.json());
      expect(await pools()).toMatchObject([
        expect.not.objectContaining({ resources: expect.anything() }),
        {
          countInventoryComplete: true,
          allocatedCount: 1,
          resources: { inventoryComplete: true, allocated: known.resources, reservedDiskGb: 3 },
        },
      ]);
      f.unbound.set(other.id, [{ ...known, provider_sandbox_id: "unknown", resources: null }]);
      expect(await pools()).toMatchObject([
        {},
        {
          countInventoryComplete: true,
          allocatedCount: 2,
          availableNodeCount: 1,
          resources: { inventoryComplete: false, allocated: known.resources, reservedDiskGb: 3 },
        },
      ]);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)("contract: a stored resource workspace reports an original-node admission refusal", async () => {
  const f = await interruptedLifecycle();
  try {
    const w = await (await f.call(f.paths, "POST", { memberId: f.scope.memberId, poolId: "budget" })).json();
    const path = f.paths + "/" + w.id;
    f.unbound.set(w.nodeId, [
      { provider_sandbox_id: "unknown", state: "running", expires_at: null, resources: null, metadata: {} },
    ]);
    for (const input of [{ cpu: 9 }, { diskGb: 6 }]) {
      const refused = await f.call(path, "PATCH", input);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        code: "NO_ELIGIBLE_NODE",
        error: expect.stringContaining("原数据节点"),
      });
    }
    expect(await (await f.call(path)).json()).toMatchObject({ cpu: 1, diskGb: 5, operation: null });
  } finally {
    await f.stop();
  }
});

for (const retained of [false, true])
  test.skipIf(!database)(
    `contract: worker expires a stopped workspace at its native deadline (retained=${retained})`,
    async () => {
      const f = await interruptedLifecycle();
      const { sandbox } = await import("@mothership/sandboxes/db"),
        { eq } = await import("drizzle-orm");
      try {
        const w = await f.assign(),
          path = f.paths + "/" + w.id;
        const binding = [...f.instances.values()][0]!;
        binding.expires_at = Date.now() + 300_000;
        if (retained) {
          await f.request(f.identity.plugin, f.root + "/members/" + f.scope.memberId, {
            cookie: f.cookie,
            method: "DELETE",
            body: { generation: await f.generation(), workspace: "retain" },
          });
          await f.module.service.reconcileSuspensions();
        } else await f.call(path + "/stop", "POST");
        expect(await (await f.call(path)).json()).toMatchObject({ state: "stopped", retained, operation: null });
        await f.db
          .update(sandbox)
          .set({ nativeExpiresAt: new Date(Date.now() - 1000) })
          .where(eq(sandbox.id, w.id));
        await f.module.service.reconcileSuspensions();
        expect(await (await f.call(path)).json()).toMatchObject({
          state: "expired",
          retained,
          operation: null,
          expiresAt: w.expiresAt,
        });
        expect((await f.call(path + "/start", "POST")).status).toBe(409);
        expect(f.instances.size).toBe(0);
        expect(f.controls.cleanupCalls).toBe(0);
      } finally {
        await f.stop();
      }
    },
  );

test.skipIf(!database)(
  "contract: explicit renewal authorizes only the registered replacement during bootstrap",
  async () => {
    const f = await interruptedLifecycle();
    const { sandbox } = await import("@mothership/sandboxes/db"),
      { eq } = await import("drizzle-orm");
    try {
      const w = await f.assign(),
        path = f.paths + "/" + w.id,
        old = [...f.instances.keys()][0]!;
      await f.db
        .update(sandbox)
        .set({ nativeExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(sandbox.id, w.id));
      const resource = crypto.randomUUID();
      const manifest = workspaceManifest(manifestAccess("fixture", f.module.service), f.preferences, resource);
      await f.preferences.set({ ...f.scope, workspaceSource: "cloud", workspaceId: w.id }, resource, false, 0, async () => true);
      const observed: { scope?: typeof f.scope | null; oldScope?: typeof f.scope | null; candidate?: unknown } = {};
      f.controls.beforeCreate = async (id) => {
        observed.scope = await f.module.service.runtimeScope(id);
        expect((await (await manifest(resourceKey("fixture", id))).json()).data.mcp).toEqual([]);
        expect((await manifest(resourceKey("fixture", old))).status).toBe(403);
        observed.oldScope = await f.module.service.runtimeScope(old);
        observed.candidate = (await (await f.call(path)).json()).pendingConfig;
        return undefined;
      };
      const end = new Date(Date.now() + 86400000).toISOString();
      expect(await (await f.call(path, "PATCH", { expiresAt: end })).json()).toMatchObject({
        state: "ready",
        expiresAt: end,
      });
      expect(observed.scope).toEqual(f.scope);
      expect(observed.oldScope).toBeNull();
      expect(observed.candidate).toMatchObject({ expiresAt: end });
      expect(observed.candidate).not.toHaveProperty("renewLease");
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "contract: bootstrap still requires an explicit renewal and active organization and member",
  async () => {
    const f = await interruptedLifecycle();
    const { sandbox } = await import("@mothership/sandboxes/db"),
      { eq } = await import("drizzle-orm");
    try {
      const w = await f.assign(),
        path = f.paths + "/" + w.id;
      let scopeWithoutRenewal, replacement: string | undefined;
      f.controls.beforeCreate = async (id) => {
        await f.db
          .update(sandbox)
          .set({ nativeExpiresAt: new Date(Date.now() - 1000) })
          .where(eq(sandbox.id, w.id));
        scopeWithoutRenewal = await f.module.service.runtimeScope(id);
        return rejected();
      };
      await f.call(path, "PATCH", { cpu: 2 });
      expect(scopeWithoutRenewal).toBeNull();
      const end = new Date(Date.now() + 86400000).toISOString();
      await f.call(path, "PATCH", { expiresAt: end });
      f.controls.beforeCreate = undefined;
      expect(await (await f.call(path + "/start", "POST")).json()).toMatchObject({ state: "ready" });
      f.controls.beforeCreate = async (id) => {
        replacement = id;
        return undefined;
      };
      f.setUncertain(true);
      await f.call(path, "PATCH", { expiresAt: new Date(Date.now() + 2 * 86400000).toISOString() });
      expect(await f.module.service.runtimeScope(replacement!)).toEqual(f.scope);
      const [row] = await f.db.select().from(sandbox).where(eq(sandbox.id, w.id));
      const candidate = row!.pendingConfig!;
      await f.db
        .update(sandbox)
        .set({ pendingConfig: { ...candidate, expiresAt: new Date(0).toISOString() } })
        .where(eq(sandbox.id, w.id));
      expect(await f.module.service.runtimeScope(replacement!)).toBeNull();
      await f.db.update(sandbox).set({ pendingConfig: candidate }).where(eq(sandbox.id, w.id));
      const setActive = (url: string, active: boolean) =>
        f.request(f.identity.plugin, url, { method: "PATCH", cookie: f.cookie, body: { active } });
      expect((await setActive(f.root, false)).status).toBe(200);
      expect(await f.module.service.runtimeScope(replacement!)).toBeNull();
      expect((await setActive(f.root, true)).status).toBe(200);
      expect(await f.module.service.runtimeScope(replacement!)).toEqual(f.scope);
      expect((await setActive(f.root + "/members/" + f.scope.memberId, false)).status).toBe(200);
      expect(await f.module.service.runtimeScope(replacement!)).toBeNull();
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "review: definitive rejection on replay unblocks edits and deletion of the same workspace",
  async () => {
    const f = await interruptedLifecycle();
    try {
      f.controls.beforeCreate = async () => Response.json({ error: { code: "UNKNOWN" } }, { status: 503 });
      const w = await f.assign(),
        path = f.paths + "/" + w.id;
      expect(w.operation).toBe("start");
      f.controls.beforeCreate = async () => rejected();
      expect(await (await f.call(path + "/retry", "POST")).json()).toMatchObject({
        state: "failed",
        actions: { edit: true, remove: true },
        error: expect.any(String),
      });
      expect((await f.call(path, "PATCH", { cpu: 2 })).status).toBe(200);
      f.setCleanup(204);
      expect((await f.call(path, "DELETE")).status).toBe(204);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "review: a definitive rejection arriving after member removal preserves delete intent and enables cleanup",
  async () => {
    const f = await interruptedLifecycle();
    try {
      const w = await f.assign(false),
        path = f.paths + "/" + w.id;
      let revokeStatus = 0;
      f.controls.beforeCreate = async () => {
        revokeStatus = (
          await f.request(f.identity.plugin, f.root + "/members/" + f.scope.memberId, {
            cookie: f.cookie,
            method: "DELETE",
            body: { generation: await f.generation(), workspace: "delete" },
          })
        ).status;
        return rejected();
      };
      expect((await f.call(path + "/start", "POST")).status).toBe(202);
      expect(revokeStatus).toBe(200);
      expect(await (await f.call(path)).json()).toMatchObject({ operation: "delete" });
      f.setCleanup(204);
      expect((await f.call(path + "/retry", "POST")).status).toBe(204);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "review: a missing native inventory yields a lower bound and stopped workspaces lock node configuration",
  async () => {
    const f = await interruptedLifecycle();
    try {
      const nodes = () => f.call("/api/workspace-resources/pools/default/nodes").then((r) => r.json());
      expect(await nodes()).toMatchObject([{ configurationLocked: false }]);
      const w = await f.assign();
      await f.call(f.paths + "/" + w.id + "/stop", "POST");
      expect(await nodes()).toMatchObject([
        { allocatedCount: 0, countInventoryComplete: true, configurationLocked: true },
      ]);
      f.controls.inventoryAvailable = false;
      expect(await nodes()).toMatchObject([
        { healthy: true, allocatedCount: 0, countInventoryComplete: false, configurationLocked: true },
      ]);
      const pool = (await (await f.call("/api/workspace-resources/pools")).json()).find((p: { id: string }) => p.id === "default");
      expect(pool).toMatchObject({ allocatedCount: 0, countInventoryComplete: false, availableNodeCount: 0 });
      f.controls.inventoryAvailable = true;
      f.unbound.set(w.nodeId, [
        { provider_sandbox_id: "unknown-limits", state: "running", expires_at: null, resources: null, metadata: {} },
      ]);
      expect(await nodes()).toMatchObject([{ allocatedCount: 1, countInventoryComplete: true }]);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "review: stopping shortly before an early native deadline does not extend a replacement lease",
  async () => {
    const f = await interruptedLifecycle(),
      { sandbox } = await import("@mothership/sandboxes/db"),
      { eq } = await import("drizzle-orm");
    try {
      const w = await f.assign(),
        path = f.paths + "/" + w.id;
      const end = Date.now() + 300_000;
      await f.db
        .update(sandbox)
        .set({ nativeExpiresAt: new Date(end) })
        .where(eq(sandbox.id, w.id));
      await f.call(path + "/stop", "POST");
      expect(await (await f.call(path + "/start", "POST")).json()).toMatchObject({ state: "ready" });
      expect([...f.instances.values()][0]!.expires_at).toBeLessThanOrEqual(end + 1000);
      expect(await (await f.call(path + "/restart", "POST")).json()).toMatchObject({ state: "ready" });
      expect([...f.instances.values()][0]!.expires_at).toBeLessThanOrEqual(end + 1000);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "review: a newly observed terminal binding cannot be restarted between worker ticks",
  async () => {
    const f = await interruptedLifecycle();
    try {
      const w = await f.assign(),
        path = f.paths + "/" + w.id,
        b = [...f.instances.values()][0]!;
      f.instances.set(b.sandbox_id, { ...b, state: "expired" });
      expect((await f.call(path + "/restart", "POST")).status).toBe(409);
      expect((await f.call(path, "PATCH", { memoryMb: 2048 })).status).toBe(409);
      expect([...f.instances.keys()]).toEqual([b.sandbox_id]);
      expect(await (await f.call(path + "/stop", "POST")).json()).toMatchObject({ state: "expired" });
      expect((await f.call(path + "/start", "POST")).status).toBe(409);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database)(
  "manual stop revokes access before a failed Cluster lookup and the worker finishes after recovery",
  async () => {
    const f = await interruptedLifecycle();
    const { sandbox } = await import("@mothership/sandboxes/db");
    const { eq } = await import("drizzle-orm");
    try {
      const workspace = await f.assign();
      const path = f.paths + "/" + workspace.id;
      const [instanceId] = f.instances.keys();
      expect(await f.module.service.runtimeScope(instanceId!)).toMatchObject({ memberId: f.scope.memberId });
      f.controls.bindingAvailable = false;
      const stopped = await f.call(path + "/stop", "POST");
      expect(stopped.status).toBe(202);
      expect(await stopped.json()).toMatchObject({ operation: "stop", error: expect.any(String) });
      const [pending] = await f.db.select().from(sandbox).where(eq(sandbox.id, workspace.id));
      expect(pending).toMatchObject({ instanceId, operation: "stop", error: expect.any(String) });
      expect(f.instances.has(instanceId!)).toBe(true);
      expect(await f.module.service.runtimeScope(instanceId!)).toBeNull();
      f.controls.bindingAvailable = true;
      await f.module.service.reconcileSuspensions();
      expect(await (await f.call(path)).json()).toMatchObject({ state: "stopped", operation: null, error: null });
      expect(f.instances.has(instanceId!)).toBe(false);
    } finally {
      await f.stop();
    }
  },
);

test.skipIf(!database).each(["default", "budget"])("recover %s in place, reject stale selections and wait for DSH", async poolId => {
  const f = await fixture();
  try {
    const root = "/api/workspace-resources";
    const list = root + "/recovery-candidates";
    const workspace = await (await f.call(f.root + "/sandboxes", "POST", { memberId: f.scope.memberId, poolId, startNow: true })).json();
    const [binding] = [...f.instances.values()];
    const proof = { instanceId: binding!.sandbox_id };
    const path = root + "/workspaces/" + workspace.id;
    const start = path + "/start", ready = path + "/readiness?instanceId=" + proof.instanceId;
    const cookie = await f.signInMember();
    expect((await f.call(list, "GET", undefined, cookie)).status).toBe(403);
    expect((await f.call(start, "POST", proof, cookie)).status).toBe(403);
    expect((await f.call(ready, "GET", undefined, cookie)).status).toBe(403);
    expect((await f.call(list.replace("workspace-", "sandbox-"))).status).toBe(404);
    expect((await f.call(start, "POST", { instanceId: crypto.randomUUID() })).status).toBe(409);
    expect((await f.call(start, "POST", { instanceId: "bad" })).status).toBe(400);
    const candidate = await (await f.call(list)).json();
    expect(candidate).toMatchObject({items:[{id:workspace.id, poolId, nodeId: poolId+"-node", ...proof}], incomplete:[]});
    expect(f.controls.starts).toBe(0);
    f.controls.runtimeState = "legacy";
    expect((await (await f.call(list)).json()).incomplete).toHaveLength(1);
    f.controls.runtimeState = "paused";
    expect((await (await f.call(list)).json()).items).toEqual([]);
    expect((await f.call(start,"POST",proof)).status).toBe(409);
    f.controls.runtimeState = "exited";
    f.controls.failStart = true;
    const failure = await f.call(start,"POST",proof);
    expect(failure.status).toBe(502);
    expect(await failure.text()).not.toContain("private");
    f.controls.failStart = false;
    expect(await (await f.call(start,"POST",proof)).json()).toEqual({id:workspace.id, changed:true});
    expect(await (await f.call(ready)).json()).toEqual({id:workspace.id, ready:false});
    f.controls.ready = true;
    expect(await (await f.call(start,"POST",proof)).json()).toEqual({id:workspace.id, changed:false});
    expect(await (await f.call(ready)).json()).toEqual({id:workspace.id, ready:true});
    expect(f.controls.starts).toBe(2);
    expect((await (await f.call(list)).json()).items).toEqual([]);
    expect([...f.instances.keys()]).toEqual([proof.instanceId]);
    binding!.expires_at = Date.now()-1;
    expect((await f.call(start,"POST",proof)).status).toBe(409);
  } finally { await f.stop(); }
});

test.skipIf(!database)("recovery scan refreshes stale direct nodes, isolates failures and skips disabled nodes", async () => {
  const f = await fixture();
  try {
    const workspace = await (await f.call(f.root + "/sandboxes", "POST", {
      memberId: f.scope.memberId, poolId: "default", startNow: true,
    })).json();
    const node = f.nodes[0]!;
    const scan = async () => (await f.call("/api/workspace-resources/recovery-candidates")).json();
    node.healthStatus = "unhealthy";
    f.controls.healthFails = true;
    expect(await scan()).toMatchObject({ items: [], incomplete: ["default / default"] });
    expect(f.controls.healthChecks).toEqual([node.id]);
    expect(f.controls.runtimeReads).toBe(0);
    f.controls.healthFails = false;
    node.status = "draining";
    f.nodes[1]!.healthStatus = "unknown";
    f.nodes[1]!.status = "disabled";
    expect(await scan()).toMatchObject({ items: [{ id: workspace.id }] });
    expect(f.controls.healthChecks).toEqual([node.id, node.id]);
    node.status = "disabled";
    expect((await scan()).items).toEqual([]);
    const instanceId = [...f.instances.keys()][0]!;
    expect((await f.call("/api/workspace-resources/workspaces/" + workspace.id + "/start", "POST", { instanceId })).status).toBe(409);
    expect(f.controls.runtimeReads).toBe(1);
    expect(f.controls.starts).toBe(0);
  } finally { await f.stop(); }
});

test.skipIf(!database).each(["organization", "member", "session"])("recovery rechecks %s after runtime inspection", async subject => {
  const f = await fixture();
  try {
    const workspace = await (await f.call(f.root + "/sandboxes", "POST", {
      memberId: f.scope.memberId, poolId: "default", startNow: true,
    })).json();
    const instanceId = [...f.instances.keys()][0]!;
    let revoked = false;
    f.controls.onInspect = async () => {
      const path = subject === "organization" ? f.root : f.root + "/members/" + f.scope.memberId;
      const response = subject === "session"
        ? await f.request(f.identity.plugin, "/api/auth/sign-out", { cookie: f.cookie, body: {} })
        : await f.request(f.identity.plugin, path, { method: "PATCH", cookie: f.cookie, body: { active: false } });
      revoked = response.ok;
    };
    const response = await f.call("/api/workspace-resources/workspaces/" + workspace.id + "/start", "POST", { instanceId });
    expect(revoked).toBe(true);
    expect(response.status).toBe(subject === "session" ? 401 : 409);
    expect(await response.json()).toMatchObject({ code: subject === "session" ? "SIGN_IN_REQUIRED" : "SANDBOX_STATE_CHANGED" });
    expect(f.controls.starts).toBe(0);
  } finally { await f.stop(); }
});
