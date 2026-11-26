import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAppWithDatabase } from "../app";
import { opensandboxServer, sandboxBinding, sandboxPool } from "../db/schema";
import { AllocationService } from "../services/allocation-service";
import { CountRecoveryService } from "../services/count-recovery-service";
import { fixture, input } from "./managed-fixture";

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
    init: async () => {
      f.db.update(sandboxPool).set({ schedulingMode: "count" }).run();
      f.db
        .update(opensandboxServer)
        .set({ maxSandboxes: 10, cpuCapacity: null, memoryCapacityMb: null, diskCapacityGb: null, gpuCapacity: null })
        .run();
    },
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
  await f.init();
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
  await f.init();
  f.servers.create({
    id: "other",
    pool_id: "p",
    name: "unhealthy",
    max_sandboxes: 3,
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
  expect(requests[0]).toMatchObject({ resourceLimits: { cpu: "8000m", memory: "10Mi" }, timeout: 60 });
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
