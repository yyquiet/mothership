import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAppWithDatabase } from "../app";
import { opensandboxServer, opensandboxTunnelConnection, sandboxBinding } from "../db/schema";
import { AllocationService } from "../services/allocation-service";
import { CountRecoveryService } from "../services/count-recovery-service";
import { fixture, input } from "./managed-fixture";

const initPath = "/api/v2/platform/default-pool";
const workspace = "3939e8cc-d97d-43e7-84ef-97c1febbd657";
const dataPath = `/api/v2/servers/n/workspaces/${workspace}/data`;
function setup(
  remote: (url: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response> = async () =>
    Response.json({ id: crypto.randomUUID() }),
) {
  const f = fixture(remote);
  const app = () =>
    createAppWithDatabase(f.config, f.db, f.sqlite, { fetch: Object.assign(remote, { preconnect: fetch.preconnect }) });
  const api = app();
  function request(
    path: string,
    method: string,
    body?: unknown,
    headers: Record<string, string> = {},
    application = api,
  ) {
    return application.handle(
      new Request(`http://cluster${path}`, {
        method,
        headers: { authorization: "Bearer test-key", "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }
  return {
    ...f,
    app,
    request,
    init: () => request(initPath, "POST", { pool_id: "p" }),
    create: (id: string, server?: string, lease?: number) =>
      request("/api/v2/pools/p/sandboxes", "POST", { ...input(id, 8), server_id: server, lease_seconds: lease }),
  };
}

test("paused count pool preserves an existing v1 allocation but rejects new allocations", async () => {
  const f = setup();
  await f.init();
  const allocate = (id: string) => f.request(`/api/v1/pools/p/sandboxes/${id}/allocate`, "POST");
  expect((await allocate("first")).ok).toBe(true);
  f.pools.update("p", { status: "disabled" });
  expect((await allocate("first")).ok).toBe(true);
  expect((await allocate("next")).ok).toBe(false);
  expect(f.lifecycle.find("next")).toBeUndefined();
});

test.each([
  "resources",
  "count",
])("%s: draining keeps HTTP and release working, receipt only consumes matching history", async (mode) => {
  let destroyed = false,
    remoteCalls = 0;
  const f = setup(async (_url, init) => {
    remoteCalls++;
    if (init?.method === "POST") return Response.json({ id: "native" });
    if (init?.method === "DELETE") destroyed = true;
    return new Response(null, { status: init?.method === "DELETE" ? 204 : destroyed ? 404 : 200 });
  });
  if (mode === "count") await f.init();
  await f.lifecycle.create("p", input("one"));
  const path = "/api/v2/sandboxes/one/released-history";
  const proof = { pool_id: "p", server_id: "n", provider_id: "native" };
  expect((await f.request(path, "DELETE", proof)).status).toBe(409);
  f.servers.update("n", { status: "draining" });
  expect((await f.request("/api/v2/pools/p/sandboxes", "POST", input("blocked"))).status).toBe(409);
  f.pools.update("p", { status: "disabled" });
  expect((await f.request("/api/v1/sandboxes/one/proxy/v1/sandboxes/native", "GET")).status).toBe(200);
  expect((await f.lifecycle.release("one")).state).toBe("released");
  expect(() => f.servers.delete("n")).toThrow();
  const calls = remoteCalls;
  for (const key of ["pool_id", "server_id", "provider_id"]) {
    expect((await f.request(path, "DELETE", { ...proof, [key]: "other" })).status).toBe(409);
    expect(f.lifecycle.find("one")?.state).toBe("released");
  }
  expect((await f.request(path, "DELETE", proof)).status).toBe(204);
  expect((await f.request(path, "DELETE", proof)).status).toBe(204);
  expect(remoteCalls).toBe(calls);
  f.servers.delete("n");
  expect(f.servers.findById("n")).toBeUndefined();
});

test("trusted initialization keeps legacy instances, node identities and configured slot limits", async () => {
  const f = setup();
  const old = await f.lifecycle.create("p", input("old"));
  expect((await f.request(initPath, "POST", { pool_id: "p" }, { authorization: "" })).status).toBe(401);
  expect((await f.request(initPath, "POST", { pool_id: "p" }, { origin: "https://browser.test" })).status).toBe(403);
  expect((await f.init()).status).toBe(200);
  expect(f.pools.findById("p")).toMatchObject({
    schedulingMode: "count",
    defaultLeaseSeconds: 2592000,
    maxLeaseSeconds: 94608000,
  });
  expect(f.servers.findById("n")).toMatchObject({ id: "n", maxSandboxes: 10 });
  f.servers.update("n", { max_sandboxes: 2 });
  expect((await f.init()).status).toBe(200);
  expect(f.servers.findById("n")?.maxSandboxes).toBe(2);
  expect(f.lifecycle.find("old")).toEqual(old);
  expect((await f.create("new", "n", 94608000)).status).toBe(201);
  expect((await f.create("overflow", "n")).status).toBe(409);
  expect((await f.create("long", "n", 94608001)).status).toBe(400);
  expect((await f.create("short", "n", 59)).status).toBe(400);
});

test("count reservations serialize duplicate creates, block v1 and v2 until verified release", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let posts = 0;
  let gone = false;
  const f = setup(async (_url, init) => {
    if (init?.method === "POST") {
      posts++;
      entered.resolve();
      await gate.promise;
      return Response.json({ id: `native-${posts}` });
    }
    return new Response(null, { status: init?.method === "DELETE" ? 204 : gone ? 404 : 200 });
  });
  expect((await f.init()).status).toBe(200);
  f.servers.update("n", { max_sandboxes: 1 });
  const first = f.create("one", "n");
  await entered.promise;
  try {
    expect((await f.create("one", "n")).status).toBe(202);
    expect((await f.create("two")).status).toBe(409);
    expect((await f.request("/api/v1/pools/p/sandboxes/legacy/allocate", "POST")).status).not.toBe(200);
  } finally {
    gate.resolve();
    await first;
  }
  expect(posts).toBe(1);
  expect((await f.request("/api/v2/sandboxes/one", "GET")).status).toBe(200);
  expect((await f.request("/api/v1/sandboxes/one/proxy/v1/sandboxes/other", "GET")).status).toBe(403);
  expect((await f.request("/api/v2/sandboxes/one", "DELETE")).status).toBe(202);
  expect((await f.create("two")).status).toBe(409);
  gone = true;
  expect((await f.request("/api/v2/sandboxes/one", "DELETE")).status).toBe(204);
  expect((await f.create("two")).status).toBe(201);
  f.db.update(sandboxBinding).set({ expiresAt: 0 }).run();
  await f.lifecycle.reconcileDue();
  expect(f.lifecycle.find("two")?.state).toBe("expired");
});

test("fixed node never falls back and resources remain per-instance native limits", async () => {
  const requests: Record<string, unknown>[] = [];
  const f = setup(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ id: crypto.randomUUID() });
  });
  expect((await f.init()).status).toBe(200);
  f.servers.create({
    id: "other",
    pool_id: "p",
    name: "unhealthy",
    workspace_root: "/root",
    api_key: "key",
    base_url: "http://other",
  });
  expect((await f.create("offline", "other")).status).toBe(409);
  f.pools.create({ id: "another", name: "another" });
  f.servers.create({
    id: "outside",
    pool_id: "another",
    name: "outside",
    workspace_root: "/root",
    api_key: "key",
    base_url: "http://third",
    max_sandboxes: 10,
  });
  f.db.update(opensandboxServer).set({ healthStatus: "healthy" }).where(eq(opensandboxServer.id, "outside")).run();
  expect((await f.create("outside", "outside")).status).toBe(409);
  const body = input("pinned", 8);
  body.resources.environment = { TOKEN: "sensitive-create-data" };
  const response = await f.request("/api/v2/pools/p/sandboxes", "POST", { ...body, server_id: "n" });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ allocation_mode: "count", server_id: "n" });
  expect(requests[0]).toMatchObject({ resourceLimits: { cpu: "8000m", memory: "10Mi" }, timeout: 2592000 });
  expect((await f.create("pinned", "other")).status).toBe(409);
  for (const path of ["/api/v2/sandboxes/pinned", "/api/v1/sandbox-allocations", "/api/v1/servers/n/resources"]) {
    const result = await f.request(path, "GET");
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("sensitive-create-data");
  }
});

test("count uncertainty retains the last slot across retries and legacy recovery passes", async () => {
  let posts = 0;
  let found = false;
  let metadata = {};
  const f = setup(async (_url, init) => {
    if (init?.method === "POST") {
      posts++;
      metadata = JSON.parse(String(init.body)).metadata;
      throw Error("connection reset after native commit");
    }
    return Response.json({
      items: found ? [{ id: "recovered", metadata }] : [],
      pagination: { hasNextPage: false, totalItems: found ? 1 : 0 },
    });
  });
  await f.init();
  f.servers.update("n", { max_sandboxes: 1 });
  expect((await f.create("lost")).status).toBe(202);
  await f.lifecycle.reconcile("lost");
  expect((await f.create("second")).status).toBe(409);
  expect((await f.create("lost")).status).toBe(202);
  found = true;
  f.db.update(sandboxBinding).set({ nextRetryAt: 0 }).run();
  const legacy = new CountRecoveryService(
    f.db,
    f.config,
    f.servers,
    new AllocationService(f.db, f.sqlite, f.config, f.lifecycle),
    Object.assign(async () => Response.json({ items: [{ id: "wrong-worker" }], pagination: { hasNextPage: false } }), {
      preconnect: fetch.preconnect,
    }),
  );
  await legacy.reconcileDue();
  expect(f.lifecycle.find("lost")?.state).toBe("uncertain");
  await f.lifecycle.reconcile("lost");
  expect(await (await f.create("lost")).json()).toMatchObject({ provider_sandbox_id: "recovered", server_id: "n" });
  expect(posts).toBe(1);
});

test("lost cleanup create is recovered by durable attempt and vanished helper never counts as erased", async () => {
  let creates = 0;
  let attempt = "";
  let gone = false;
  let recovered = false;
  const f = setup(async (url, init) => {
    const target = new URL(String(url));
    if (init?.method === "POST" && target.pathname === "/v1/sandboxes") {
      creates++;
      attempt = JSON.parse(String(init.body)).metadata["mothership.cleanup_attempt"];
      if (creates === 1) throw Error("lost response");
      return Response.json({ id: "new-helper" });
    }
    if (target.pathname === "/v1/sandboxes") {
      expect(new URLSearchParams(target.searchParams.get("metadata")!).get("mothership.cleanup_attempt")).toBe(attempt);
      recovered = true;
      return Response.json({
        items: [{ id: "original-helper", metadata: { "mothership.cleanup_attempt": attempt } }],
        pagination: { hasNextPage: false, totalItems: 1 },
      });
    }
    if (target.pathname.includes("original-helper")) return new Response(null, { status: 404 });
    if (target.pathname.includes("/proxy/")) return Response.json({ attempt_id: attempt, empty: true });
    if (init?.method === "DELETE") gone = true;
    return new Response(null, { status: gone ? 404 : 200 });
  });
  const body = { image: "trusted" };
  expect((await f.request(dataPath, "DELETE", body)).status).toBe(503);
  expect((await f.request(dataPath, "DELETE", body, {}, f.app())).status).toBe(502);
  expect(recovered).toBe(true);
  expect(creates).toBe(1);
  expect((await f.request(dataPath, "DELETE", body)).status).toBe(204);
  expect(creates).toBe(2);
});

test("cleanup restricts path and identity; a missing helper or wrong proof never confirms deletion", async () => {
  let creates = 0;
  let outcome = "pending";
  let receipt = "";
  let destroyed = false;
  const f = setup(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST" && path === "/v1/sandboxes") {
      creates++;
      destroyed = false;
      const body = JSON.parse(String(init.body));
      receipt = body.metadata["mothership.cleanup_attempt"];
      expect(body.volumes).toEqual([
        {
          name: "workspace",
          host: { path: `/data/ws/mothership/${workspace}` },
          mountPath: "/mnt/workspace",
          readOnly: false,
        },
        { name: "workspace-root", host: { path: "/data/ws" }, mountPath: "/mnt/workspace-root", readOnly: true },
      ]);
      expect(JSON.stringify(body)).not.toContain("test-key");
      return Response.json({ id: `helper-${creates}` });
    }
    if (path.includes("/proxy/"))
      return outcome === "pending"
        ? new Response(null, { status: 503 })
        : Response.json({ attempt_id: outcome === "good" ? receipt : "wrong", empty: true });
    if (init?.method === "DELETE") {
      destroyed = true;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: destroyed ? 404 : 200 });
  });
  const body = { image: "trusted-dsh" };
  f.servers.update("n", { status: "draining" });
  f.pools.update("p", { status: "disabled" });
  expect((await f.request(dataPath, "DELETE", body, { authorization: "" })).status).toBe(401);
  expect((await f.request(dataPath.replace(workspace, "..%2Fother"), "DELETE", body)).status).toBe(400);
  const pending = await Promise.all([f.request(dataPath, "DELETE", body), f.request(dataPath, "DELETE", body)]);
  expect(pending.map((r) => r.status)).toEqual([202, 202]);
  expect(creates).toBe(1);
  expect(() => f.servers.delete("n")).toThrow("pending workspace cleanup");
  expect(() => f.servers.update("n", { workspace_root: "/different" })).toThrow("pending workspace cleanup");
  outcome = "wrong";
  expect((await f.request(dataPath, "DELETE", body)).status).toBe(502);
  outcome = "good";
  expect((await f.request(dataPath, "DELETE", body, {}, f.app())).status).toBe(204);
  expect((await f.request(dataPath, "DELETE", body)).status).toBe(204);
  expect(creates).toBe(1);
  expect(destroyed).toBe(true);
});

for (const missing of ["metadata", "matching attempt", "pagination", "totalItems", "hasNextPage"]) {
  test(`unknown create without ${missing} keeps its slot and forbids proxy and destruction`, async () => {
    const calls: string[] = [];
    let metadata: Record<string, string> = {};
    const f = setup(async (url, init) => {
      const path = new URL(String(url)).pathname;
      calls.push(`${init?.method} ${path}`);
      if (init?.method === "POST") {
        metadata = JSON.parse(String(init.body)).metadata;
        throw Error("unknown outcome");
      }
      const item = {
        id: "candidate",
        metadata: missing === "metadata" ? undefined : missing === "matching attempt" ? {} : metadata,
      };
      const pagination =
        missing === "pagination"
          ? undefined
          : {
              totalItems: missing === "totalItems" ? undefined : 1,
              hasNextPage: missing === "hasNextPage" ? undefined : false,
            };
      return Response.json({ items: [item], pagination });
    });
    await f.init();
    f.servers.update("n", { max_sandboxes: 1 });
    expect((await f.create("lost")).status).toBe(202);
    await f.lifecycle.reconcile("lost");
    expect(f.lifecycle.find("lost")).toMatchObject({ state: "uncertain", provider_sandbox_id: null });
    expect(
      (await f.request("/api/v1/sandboxes/lost/proxy/v1/sandboxes/candidate/proxy/3080/private", "GET")).status,
    ).toBe(409);
    expect((await f.request("/api/v2/sandboxes/lost", "DELETE")).status).toBe(202);
    expect((await f.create("other")).status).toBe(409);
    expect(calls.every((call) => call.endsWith(" /v1/sandboxes"))).toBe(true);
  });
}

for (const mode of ["direct", "tunnel"] as const) {
  test(`pending cleanup pins ${mode} even across the tunnel health probe`, async () => {
    const checking = Promise.withResolvers<void>();
    const offline = Promise.withResolvers<void>();
    const contacted: string[] = [];
    let attempt = "";
    let gone = false;
    const f = setup(async (url, init) => {
      const target = new URL(String(url));
      if (target.pathname === "/health") {
        checking.resolve();
        await offline.promise;
        throw Error("offline");
      }
      contacted.push(target.host);
      if (init?.method === "POST" && target.pathname === "/v1/sandboxes") {
        attempt = JSON.parse(String(init.body)).metadata["mothership.cleanup_attempt"];
        return Response.json({ id: "helper" });
      }
      if (target.pathname.includes("/proxy/")) {
        const original = mode === "direct" ? target.host === "node" : target.host !== "node";
        return original ? new Response(null, { status: 503 }) : Response.json({ attempt_id: attempt, empty: true });
      }
      if (init?.method === "DELETE") gone = true;
      return new Response(null, { status: gone ? 404 : 200 });
    });
    const now = Date.now();
    f.db.update(opensandboxServer).set({ transportMode: mode, routeHost: "n.tunnel" }).run();
    f.db
      .insert(opensandboxTunnelConnection)
      .values({
        serverId: "n",
        frpRunId: "frp",
        status: "connected",
        healthStatus: "healthy",
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const migration = mode === "direct" ? f.request("/api/v1/servers/n/tunnel", "PUT") : undefined;
    if (migration) await checking.promise;
    try {
      expect((await f.request(dataPath, "DELETE", { image: "trusted" })).status).toBe(202);
    } finally {
      offline.resolve();
    }
    const changed = await (migration ?? f.request("/api/v1/servers/n", "PUT", { transport_mode: "direct" }));
    const retried = await f.request(dataPath, "DELETE", { image: "trusted" });
    expect(retried.status).toBe(202);
    expect(changed.status).toBe(409);
    expect(f.servers.findById("n")?.transportMode).toBe(mode);
    expect(new Set(contacted)).toEqual(new Set([mode === "direct" ? "node" : new URL(f.config.frpInternalUrl).host]));
  });
}

test("an incomplete tunnel migration preserves the original direct backend", async () => {
  const f = setup(async () => {
    throw Error("offline");
  });
  f.sqlite.exec(
    "CREATE TRIGGER reject_token BEFORE INSERT ON opensandbox_server_credential BEGIN SELECT RAISE(ABORT, 'credential storage unavailable'); END",
  );
  expect((await f.request("/api/v1/servers/n/tunnel", "PUT")).status).toBe(400);
  expect(f.servers.findById("n")).toMatchObject({ transportMode: "direct", routeHost: null });
});
