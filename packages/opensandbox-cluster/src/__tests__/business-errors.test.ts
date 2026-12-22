import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { opensandboxServer, sandboxBinding } from "../db/schema";
import { fixture, input } from "./managed-fixture";

function api(
  remote: typeof fetch = Object.assign(async () => Response.json({ id: "native" }), { preconnect: fetch.preconnect }),
) {
  const f = fixture(remote);
  const logs: unknown[] = [];
  const write = (_message: string, data: unknown) => logs.push(data);
  const app = createAppWithDatabase(f.config, f.db, f.sqlite, {
    fetch: remote,
    httpLog: { info: write, error: write },
  });
  const send = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
    app.handle(
      new Request("http://cluster" + path, {
        method,
        headers: { authorization: "Bearer test-key", "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  return { ...f, send, logs };
}

test("legacy v1 status and code remain usable when the route adds a reason", async () => {
  const { send } = api();
  for (const [path, method, body, status, code, reason] of [
    ["/api/v1/pools/absent", "GET", undefined, 404, "INVALID_REQUEST", "POOL_MISSING"],
    ["/api/v1/pools/p", "DELETE", undefined, 409, "CONFLICT", "POOL_IN_USE"],
    ["/api/v1/pools", "POST", { id: "a", name: "A", tags: [""] }, 400, "INVALID_REQUEST", "INVALID_TAGS"],
    ["/api/v1/servers/n", "PUT", { workspace_root: "../private-marker" }, 400, "INVALID_REQUEST", "WORKSPACE_ROOT"],
    ["/api/v1/servers/n/tunnel", "PUT", undefined, 409, "INVALID_REQUEST", "TUNNEL_ONLINE"],
    ["/api/v1/servers/n/tunnel/token", "DELETE", undefined, 404, "INVALID_REQUEST", "TUNNEL_CREDENTIAL"],
    ["/api/v1/pools/p/sandboxes/s/allocate", "POST", undefined, 409, "NO_CAPACITY", "RESOURCE_POOL"],
    ["/api/v1/sandboxes/missing/allocation", "GET", undefined, 404, "NOT_FOUND", "ALLOCATION_MISSING"],
    ["/api/v2/pools/p/sandboxes", "POST", input("too-large", 1), 409, "NO_CAPACITY", "NO_RESOURCES"],
  ] as const) {
    const response = await send(path, method, body);
    expect(response.status, path).toBe(status);
    expect(response.headers.get("x-request-id")).toMatch(/^[a-f0-9-]{36}$/);
    expect(await response.json(), path).toMatchObject({
      error: { code, message: expect.any(String), details: { params: { reason } } },
    });
  }
});
test("lease limit follows the pool and a mismatched history receipt cannot remove a binding", async () => {
  const { pools, send, db } = api();
  for (const limit of [120, 7200]) {
    pools.update("p", { max_lease_seconds: limit });
    const response = await send("/api/v2/pools/p/sandboxes", "POST", { ...input("lease"), lease_seconds: limit + 1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_REQUEST", details: { params: { reason: "LEASE_LIMIT", limit } } },
    });
  }
  expect((await send("/api/v2/pools/p/sandboxes", "POST", input("lease"))).status).toBe(201);
  db.update(sandboxBinding).set({ state: "released" }).run();
  const path = "/api/v2/sandboxes/lease/released-history";
  const receipt = { pool_id: "p", server_id: "n", provider_id: "native" };
  const denied = await send(path, "DELETE", receipt, { Origin: "http://cluster" });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({
    error: { code: "FORBIDDEN", details: { params: { reason: "SERVICE_ONLY" } } },
  });
  const conflict = await send(path, "DELETE", { ...receipt, provider_id: "another" });
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({
    error: { code: "IDEMPOTENCY_CONFLICT", details: { params: { reason: "RECEIPT_MISMATCH" } } },
  });
  const ok = await send(path, "DELETE", receipt);
  expect(ok.status).toBe(204);
  expect(await ok.text()).toBe("");
  expect((await send(path, "DELETE", receipt)).status).toBe(204);
});
test("native rejection is summarized, private errors and old health text cannot reach diagnostics", async () => {
  const remote = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST")
        return Response.json(
          { detail: { code: "DOCKER::SANDBOX_START_FAILED", message: "private-marker" } },
          { status: 500 },
        );
      throw new Error("private-marker");
    },
    { preconnect: fetch.preconnect },
  );
  const { send, logs, db } = api(remote);
  db.update(opensandboxServer).set({ lastError: "private-marker" }).run();
  const read = await send("/api/v1/servers/n");
  expect(read.headers.get("etag")).toBeTruthy();
  expect(await read.text()).not.toContain("private-marker");
  const request = input("new");
  request.resources.environment = { PRIVATE: "private-marker" };
  request.sandbox.entrypoint = ["private-marker"];
  const rejected = await send("/api/v2/pools/p/sandboxes", "POST", request);
  expect(rejected.status).toBe(502);
  expect(await rejected.json()).toEqual({
    error: {
      code: "CREATE_FAILED",
      message: "sandbox start failed",
      details: { params: { reason: "START_FAILED", upstreamStatus: 500 } },
    },
  });
  const checked = await send("/api/v1/servers/n/health-check", "POST");
  expect(checked.status).toBe(200);
  expect(await checked.json()).toMatchObject({
    healthStatus: "unhealthy",
    lastErrorCode: "SERVER_UNHEALTHY",
    lastError: "health check failed",
  });
  expect(db.select().from(opensandboxServer).get()?.lastError).toBe("health check failed");
  for (let i = 0; logs.length < 6 && i < 100; i++) await Bun.sleep(2);
  expect(logs).toHaveLength(6);
  expect(JSON.stringify(logs)).not.toContain("private-marker");
});
test("native errors retain original bytes and status but cannot impersonate proxy control headers", async () => {
  const bytes = '{"error":{"code":"UNAUTHORIZED","message":"private-marker"}}';
  const remote = Object.assign(
    async () =>
      new Response(bytes, {
        status: 401,
        headers: { "Content-Type": "application/json", "X-Cluster-Error": "true", "X-Cluster-Create-Rejected": "true" },
      }),
    { preconnect: fetch.preconnect },
  );
  const { send, db, logs } = api(remote);
  const server = await send("/api/v1/servers/n");
  const path = "/api/v1/servers/n/proxy/v1/sandboxes";
  const native = await send(path, "GET", undefined, {
    "X-Cluster-Native-Admin": "true",
    "If-Match": server.headers.get("etag")!,
  });
  expect(native.status).toBe(401);
  expect(native.headers.has("X-Cluster-Error")).toBe(false);
  expect(native.headers.has("X-Cluster-Create-Rejected")).toBe(false);
  expect(await native.text()).toBe(bytes);
  const owned = await send(path, "GET", undefined, { authorization: "Bearer wrong" });
  expect(owned.status).toBe(401);
  expect(owned.headers.get("X-Cluster-Error")).toBe("true");
  db.update(opensandboxServer).set({ healthStatus: "unhealthy" }).run();
  const stale = await send(path, "GET", undefined, { "X-Cluster-Native-Admin": "true", "If-Match": "stale" });
  expect(stale.status).toBe(412);
  expect(await stale.json()).toMatchObject({ error: { code: "PRECONDITION_FAILED" } });
  for (let i = 0; logs.length < 8 && i < 100; i++) await Bun.sleep(2);
  expect(logs).toHaveLength(8);
  expect(JSON.stringify(logs)).not.toContain("private-marker");
});
test("only live failures receive derived codes and deleted rows cannot leak old diagnostics", async () => {
  const { send, db, lifecycle } = api();
  await lifecycle.create("p", input("s"));
  for (const [state, code] of [
    ["uncertain", "CREATE_UNKNOWN"],
    ["releasing", "RECONCILIATION_FAILED"],
    ["active", undefined],
    ["failed", "CREATE_FAILED"],
  ] as const) {
    db.update(sandboxBinding).set({ state, lastError: "private-marker" }).run();
    for (const path of ["/api/v1/sandbox-allocations", "/api/v2/sandboxes/s", "/api/v1/sandboxes/s/allocation"]) {
      const response = await send(path);
      expect(response.status).toBe(200);
      const json = (await response.json()) as { items?: { failure_code?: string }[]; failure_code?: string };
      expect((json.items?.[0] ?? json).failure_code).toBe(code);
      expect(JSON.stringify(json)).not.toContain("private-marker");
    }
  }
  await send("/api/v2/sandboxes/s", "DELETE");
  db.update(opensandboxServer).set({ lastError: "private-marker" }).run();
  const removed = await send("/api/v1/servers/n", "DELETE");
  expect(removed.status).toBe(200);
  const data = await removed.text();
  expect(data).not.toContain("private-marker");
  expect(data).not.toContain("apiKeyCiphertext");
});
test("an invalid tunnel ID is rejected before registration", async () => {
  const { send, servers } = api();
  const response = await send("/api/v1/servers", "POST", {
    id: "invalid id",
    name: "New",
    pool_id: "p",
    transport_mode: "tunnel",
    workspace_root: "/work",
    api_key: "private-marker",
    cpu_capacity: 1,
    memory_capacity_mb: 512,
    disk_capacity_gb: 10,
    gpu_capacity: 0,
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { code: "INVALID_REQUEST", details: { params: { reason: "SERVER_ID" } } },
  });
  expect(servers.findById("invalid id")).toBeUndefined();
});
