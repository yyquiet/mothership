import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCluster, createSandboxesModule, initializeBuiltinResources } from "@mothership/sandboxes";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : null;
let clusterProcess: ReturnType<typeof Bun.spawn> | undefined;
let folder: string;
const providers: ReturnType<typeof nativeNode>[] = [];
let f: Awaited<ReturnType<typeof enterpriseFixture>>;
let module: ReturnType<typeof createSandboxesModule>;
let upstream: URL;

/** Simulates only the external OpenSandbox provider; Cluster, PostgreSQL and business routes remain real. */
function nativeNode() {
  const items = new Map<string, any>();
  let reads = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/health") return Response.json({ status: "healthy" });
    if (request.method === "GET") reads++;
    if (path === "/v1/sandboxes" && request.method === "GET")
      return Response.json({ items: [...items.values()], pagination: { hasNextPage: false, totalItems: items.size } });
    if (path === "/v1/sandboxes" && request.method === "POST") {
      const body = await request.json(), id = crypto.randomUUID();
      const item = { ...body, id, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), status: { state: "Running" } };
      items.set(id, item);
      return Response.json(item, { status: 201 });
    }
    const id = path.split("/")[3]!;
    if (request.method === "DELETE") { items.delete(id); return new Response(null, { status: 204 }); }
    return items.has(id) ? Response.json(items.get(id)) : new Response(null, { status: 404 });
  }});
  return { server, items, reads: () => reads };
}

/** Sends the generic Cluster protocol over a separate process, never importing its internals. */
async function raw(path: string, method = "GET", body?: unknown) {
  return fetch(new URL(path, upstream), { method, headers: { Authorization: "Bearer resource-integration-key", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
}
const call = (path: string, method = "GET", body?: unknown, cookie?: string) =>
  f.request(module.plugin, path, { method, body, cookie: cookie ?? f.cookie });

beforeAll(async () => {
  if (!database) return;
  folder = mkdtempSync(join(tmpdir(), "mothership-resource-api-"));
  const ports = [Bun.serve({ port: 0, fetch: () => new Response() }), Bun.serve({ port: 0, fetch: () => new Response() })];
  const [port, pluginPort] = ports.map(s => s.port!);
  await Promise.all(ports.map(s => s.stop(true)));
  upstream = new URL("http://127.0.0.1:" + port);
  clusterProcess = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: new URL("../../../packages/opensandbox-cluster/", import.meta.url).pathname,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), FRP_PLUGIN_PORT: String(pluginPort), FRP_PUBLIC_ADDRESS: "localhost",
      FRP_TOKEN: "resource-test", CLUSTER_SERVICE_API_KEY: "resource-integration-key", SERVER_API_KEY_ENCRYPTION_KEY: "0".repeat(32),
      DATABASE_PATH: join(folder, "cluster.sqlite"), LOG_LEVEL: "silent" },
    stdout: "ignore", stderr: "pipe",
  });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(new URL("/health", upstream)).then(r => r.ok).catch(() => false)) { ready = true; break; }
    await Bun.sleep(50);
  }
  if (!ready) { clusterProcess.kill(); throw new Error("Standalone Cluster did not start: " + await new Response(clusterProcess.stderr as ReadableStream).text()); }
  for (const [pool, node, kind] of [["default", "default-node", "workspace"], ["tool-default", "tool-node", "tool"]] as const) {
    const provider = nativeNode(); providers.push(provider);
    const response = await raw("/api/v1/pools", "POST", { id: pool, name: "内置池", scheduling_mode: "count",
      default_lease_seconds: 1800, max_lease_seconds: 7200, tags: ["usage:" + kind] });
    expect(response.status).toBe(200);
    expect((await raw("/api/v1/servers", "POST", { id: node, pool_id: pool, name: "内置节点", base_url: provider.server.url.origin,
      workspace_root: "/workspace", api_key: "provider-test", max_sandboxes: 10 })).status).toBe(200);
  }
  f = await enterpriseFixture(database.db);
  const cluster = createCluster({ url: upstream, key: "resource-integration-key", poolId: "default", cpu: 1, memoryMb: 1024, diskGb: 5, relaySecret: "test" });
  module = createSandboxesModule({ db: database.db, identity: f.identity, cluster, image: "trusted", persistent: true,
    poolId: "default", nodeId: "default-node", toolPoolId: "tool-default", toolNodeId: "tool-node" });
}, 30000);

afterAll(async () => {
  if (clusterProcess) { clusterProcess.kill(); await clusterProcess.exited; }
  await Promise.all(providers.map(p => p.server.stop(true)));
  await database?.client.end();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

test.skipIf(!database)("both platform APIs isolate pools, nodes and foreign-ID mutations before contacting a provider", async () => {
  expect((await (await call("/api/runtime/pools")).json()).map((p: any) => p.id)).toEqual(["default"]);
  expect((await (await call("/api/sandbox-resources/pools")).json()).map((p: any) => p.id)).toEqual(["tool-default"]);
  for (const [base, foreignPool, foreignNode, provider] of [
    ["/api/runtime", "tool-default", "tool-node", providers[1]],
    ["/api/sandbox-resources", "default", "default-node", providers[0]],
  ] as const) {
    const before = provider!.reads();
    for (const [path, method, body] of [
      ["/pools/" + foreignPool + "/nodes", "GET"], ["/pools/" + foreignPool, "PATCH", { name: "crossed" }],
      ["/pools/" + foreignPool, "DELETE"], ["/nodes/" + foreignNode + "/instances", "GET"],
      ["/nodes/" + foreignNode, "PATCH", { active: false }], ["/nodes/" + foreignNode, "DELETE"], ["/nodes/" + foreignNode + "/check", "POST"],
    ] as const) expect((await call(base + path, method, body)).status).toBe(404);
    expect(provider!.reads()).toBe(before);
    expect((await call(base + "/nodes", "POST", { poolId: foreignPool, name: "forged", baseUrl: "http://unused.example", workspaceRoot: "/workspace",
      apiKey: "never-sent", maxSandboxes: 1 })).status).toBe(404);
  }
  const member = await f.signInMember();
  expect((await call("/api/sandbox-resources/pools", "GET", undefined, member)).status).toBe(403);
});

test.skipIf(!database)("custom tags cannot claim a reserved namespace and normal updates retain the fixed API purpose", async () => {
  for (const tags of [["usage:workspace"], ["usage:tool"], ["usage:other"], [" USAGE:tool "], ["ｕｓａｇｅ：workspace"]]) {
    const response = await call("/api/sandbox-resources/pools", "POST", { name: "Invalid", mode: "count", tags, defaultLeaseSeconds: 60, maxLeaseSeconds: 600 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_CUSTOM_TAG" });
  }
  const created = await call("/api/sandbox-resources/pools", "POST", { name: "Custom", mode: "count", tags: [" env:prod ", "env:prod"], defaultLeaseSeconds: 60, maxLeaseSeconds: 600 });
  expect(created.status).toBe(200);
  const pool = await created.json();
  expect(pool.tags).toEqual(["usage:tool", "env:prod"]);
  const updated = await call("/api/sandbox-resources/pools/" + pool.id, "PATCH", { tags: ["region:east"] });
  expect((await updated.json()).tags).toEqual(["usage:tool", "region:east"]);
  expect((await call("/api/runtime/pools/" + pool.id + "/nodes")).status).toBe(404);
});

test.skipIf(!database)("both built-in pools and nodes are editable and retain immutable non-delete identity", async () => {
  for (const [base, pool, node] of [["/api/runtime", "default", "default-node"], ["/api/sandbox-resources", "tool-default", "tool-node"]]) {
    const edited = await call(base + "/pools/" + pool, "PATCH", { name: "Renamed built-in", defaultLeaseSeconds: 2400, maxLeaseSeconds: 9600 });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ protected: true, name: "Renamed built-in", defaultLeaseSeconds: 2400 });
    const editedNode = await call(base + "/nodes/" + node, "PATCH", { name: "Renamed node", maxSandboxes: 12 });
    expect(editedNode.status).toBe(200);
    expect(await editedNode.json()).toMatchObject({ protected: true, name: "Renamed node", maxSandboxes: 12 });
    expect((await call(base + "/pools/" + pool, "DELETE")).status).toBe(409);
    expect((await call(base + "/nodes/" + node, "DELETE")).status).toBe(409);
    expect((await call(base + "/nodes/" + node + "/check", "POST")).status).toBe(200);
  }
});

test.skipIf(!database)("repeated initialization preserves edited defaults, credentials, location and scheduling state", async () => {
  await call("/api/runtime/nodes/default-node", "PATCH", { active: false });
  await initializeBuiltinResources({ url: upstream, key: "resource-integration-key", poolId: "default", nodeId: "default-node",
    nodeUrl: "http://outdated-bootstrap.example", nodeKey: "outdated-key", workspaceRoot: "/outdated" });
  expect(await (await raw("/api/v1/pools/default")).json()).toMatchObject({ name: "Renamed built-in", defaultLeaseSeconds: 2400 });
  expect(await (await raw("/api/v1/servers/default-node")).json()).toMatchObject({ name: "Renamed node", maxSandboxes: 12, status: "draining",
    baseUrl: providers[0]!.server.url.origin, workspaceRoot: "/workspace" });
  await call("/api/runtime/nodes/default-node", "PATCH", { active: true });
});

test.skipIf(!database)("ordinary nodes in built-in pools remain removable and duplicate connections cannot cross pools", async () => {
  const provider = nativeNode(); providers.push(provider);
  const created = await call("/api/sandbox-resources/nodes", "POST", { poolId: "tool-default", name: "Additional node",
    baseUrl: provider.server.url.origin, workspaceRoot: "/workspace", apiKey: "test-provider", maxSandboxes: 2 });
  expect(created.status).toBe(200);
  const node = await created.json();
  expect(node.protected).toBe(false);
  expect((await call("/api/runtime/nodes", "POST", { poolId: "default", name: "Duplicate",
    baseUrl: provider.server.url.origin, workspaceRoot: "/workspace", apiKey: "test-provider", maxSandboxes: 2 })).status).toBe(409);
  expect((await call("/api/sandbox-resources/nodes/" + node.id, "DELETE")).status).toBe(204);
});

test.skipIf(!database)("unclassified and conflicting pools are hidden and member workspaces reject tool pools", async () => {
  for (const [id, tags] of [["unknown", []], ["conflicting", ["usage:workspace", "usage:tool"]], ["future", ["usage:future"]]] as const) {
    expect((await raw("/api/v1/pools", "POST", { id, name: id, tags })).status).toBe(200);
    for (const base of ["/api/runtime", "/api/sandbox-resources"]) {
      expect((await call(base + "/pools/" + id + "/nodes")).status).toBe(404);
      expect((await (await call(base + "/pools")).json()).some((p: any) => p.id === id)).toBe(false);
    }
  }
  const options = await (await call("/api/organizations/" + f.scope.organizationId + "/workspace-options")).json();
  expect(options.pools.some((p: any) => p.id === "tool-default")).toBe(false);
  expect((await call("/api/organizations/" + f.scope.organizationId + "/sandboxes", "POST", { memberId: f.scope.memberId, poolId: "tool-default" })).status).toBe(404);
});

test.skipIf(!database)("instance views exclude unbound provider instances and remain isolated while paused", async () => {
  for (const [base, pool, node, provider] of [
    ["/api/runtime", "default", "default-node", providers[0]], ["/api/sandbox-resources", "tool-default", "tool-node", providers[1]],
  ] as const) {
    const allocation = await raw("/api/v2/pools/" + pool + "/sandboxes", "POST", { sandbox_id: "allocation-" + node, server_id: node, lease_seconds: 600,
      resources: { cpu: 1, memoryMb: 1024, diskGb: 5, gpuCount: 0 }, sandbox: { image: { uri: "test" } } });
    expect(allocation.status).toBe(201);
    provider!.items.set("unattributed-" + node, { id: "unattributed-" + node, status: { state: "Running" }, resourceLimits: { cpu: "1", memory: "1Gi" } });
    const rows = await (await call(base + "/nodes/" + node + "/instances")).json();
    expect(rows.map((i: any) => i.instanceId)).toEqual(["allocation-" + node]);
    expect(JSON.stringify(rows)).not.toContain("unattributed");
    expect((await call(base + "/pools/" + pool, "PATCH", { active: false })).status).toBe(200);
    const retained = await (await call(base + "/nodes/" + node + "/instances")).json();
    expect(retained).toHaveLength(1);
    expect((await raw("/api/v2/sandboxes/allocation-" + node)).status).toBe(200);
    expect((await raw("/api/v2/pools/" + pool + "/sandboxes", "POST", { sandbox_id: "paused-" + node, server_id: node,
      resources: { cpu: 1, memoryMb: 1024, diskGb: 5, gpuCount: 0 }, sandbox: { image: { uri: "test" } } })).status).toBe(400);
    expect((await raw("/api/v2/sandboxes/paused-" + node)).status).toBe(404);
  }
});

