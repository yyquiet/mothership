import { expect, test } from "bun:test";
import { WorkspaceError, type Workspace } from "../../types";
import { createCluster, type Cluster } from "../../adapters/cluster";
import { createWorkspaceService } from "../workspaces";
import { cleanupWorkspace } from "../workspace-cleanup";

/** Keeps durable business state separate from the simulated native execution node. */
function fixture() {
  let row: Workspace = {
    id: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(),
    image: "trusted:test", instanceId: null, providerId: null, releasedHistory: null, state: "stopped", persistent: true,
    poolId: "pool", nodeId: "node", nodeRoot: "/workspace", nodeTarget: JSON.stringify(["direct", "http://node", null]),
    cpu: 1, memoryMb: 1024, diskGb: 5, retained: false, operation: "delete", pendingConfig: null,
    createLeaseSeconds: null, createPending: false, nativeExpiresAt: null, error: null, revision: 0,
    expiresAt: new Date(Date.now() + 60000), updatedAt: new Date(), cleanup: null,
  };
  const controls = { creates: 0, proofs: 0, deleted: false, loseCreate: true, forged: false, duplicate: false, empty: false, root: "/workspace" };
  const images: string[] = [];
  const api = {
    async node() { return { id: "node", poolId: "pool", name: "Node", baseUrl: "http://node", workspaceRoot: controls.root,
      configurationEtag: '"config"', transportMode: "direct" as const, status: "active", healthStatus: "healthy", routeHost: null,
      maxSandboxes: 1, cpuCapacity: null, memoryCapacityMb: null, diskCapacityGb: null }; },
    async native(_node: string, path: string, init: RequestInit, tag: string) {
      expect(tag).toBe('"config"');
      if (init.method === "POST" && path === "/v1/sandboxes") {
        controls.creates++;
        const body = JSON.parse(String(init.body));
        images.push(body.image.uri);
        expect(body.volumes[0].host.path).toBe(`workspaces/${row.id}`);
        if (controls.loseCreate) throw new Error("lost native create reply");
        return Response.json({ id: "helper" });
      }
      if (path.startsWith("/v1/sandboxes?")) {
        const metadata = { "mothership.cleanup_attempt": row.cleanup!.attemptId };
        const items = controls.empty ? [] : [{ id: "helper", metadata }, ...(controls.duplicate ? [{ id: "other", metadata }] : [])];
        return Response.json({ items, pagination: { hasNextPage: false, totalItems: items.length } });
      }
      if (init.method === "POST") {
        controls.proofs++;
        return Response.json({ attempt_id: controls.forged ? "wrong" : row.cleanup!.attemptId, empty: true });
      }
      if (init.method === "DELETE") { controls.deleted = true; return new Response(null, { status: 204 }); }
      return new Response(null, { status: controls.deleted ? 404 : 200 });
    },
  };
  const run = (image = "trusted:test") => cleanupWorkspace(api, row, image, async cleanup => { row = { ...row, cleanup, revision: row.revision + 1 }; });
  return { controls, images, run, api, row: () => row };
}

function worker(initial: Workspace, api: ReturnType<typeof fixture>["api"], create?: Cluster["create"]) {
  let row = initial;
  let erased = false;
  const repo = {
    read: async () => ({ ...row }), candidates: async () => [row],
    update: async (_: Workspace, patch: Partial<Workspace>) => row = { ...row, ...patch, revision: row.revision + 1 },
    rejectAttempt: async (_: Workspace, error: string) => row = {
      ...row, error, revision: row.revision + 1, instanceId: null, createPending: false, state: "failed",
    },
    erase: async () => { erased = true; },
  };
  const deps = { image: row.image, cluster: { runtime: api, create }, identity: {
    workspaceMember: async () => ({ active: true }), activeMember: async () => true,
  } };
  const runtime = {
    images: [row.image], verifyLocation: async () => {}, getPool: async () => ({}),
    select: async () => { if (create) return; throw new WorkspaceError(409, "safe", "NO_ELIGIBLE_NODE", { reason: "NODE" }); },
  };
  type Args = Parameters<typeof createWorkspaceService>;
  const service = () => createWorkspaceService(deps as unknown as Args[0], repo as unknown as Args[1],
    runtime as unknown as Args[2], async run => run());
  return { service, read: repo.read, erased: () => erased };
}

test("a cleanup configuration failure survives a worker restart and clears on verified progress", async () => {
  const f = fixture();
  const state = worker({ ...f.row(), cleanup: { phase: "ready", providerId: "helper", attemptId: "test",
    nodeEtag: '"previous"', image: f.row().image } }, f.api);
  expect((await state.service().reconcileSuspensions()).failed).toBe(1);
  const saved = await state.read();
  expect(saved.cleanup?.failureCode).toBe("SANDBOX_CLEANUP_NODE_CHANGED");
  const fresh = state.service();
  const view = await fresh.view(saved);
  expect(view.errorCode).toBe("SANDBOX_CLEANUP_NODE_CHANGED");
  expect(view.error).toContain("清理期间");
  expect(view).not.toHaveProperty("cleanup");
  const malformed = { ...saved, cleanup: { ...saved.cleanup!, failureCode: "ACCOUNT_CHANGED" } } as unknown as Workspace;
  expect((await fresh.view(malformed)).errorCode).toBe("SANDBOX_OPERATION_FAILED");
  expect(f.controls.proofs).toBe(0);
  expect(state.erased()).toBeFalse();
  const original = f.api.node;
  f.api.node = async () => ({ ...await original(), configurationEtag: '"previous"' });
  f.api.native = async (_, path, init) => {
    if (init.method === "POST" && path.endsWith("/test")) return Response.json({ attempt_id: "test", empty: true });
    return new Response(null, { status: init.method === "DELETE" ? 204 : 404 });
  };
  expect((await fresh.reconcileSuspensions()).failed).toBe(0);
  expect(state.erased()).toBeTrue();
  expect((await state.read()).cleanup?.failureCode).toBeUndefined();
  expect((await state.read()).error).toBeNull();
});

test("polling retains a worker admission subtype only for the matching workspace revision", async () => {
  const f = fixture();
  const state = worker({ ...f.row(), operation: "start" }, f.api);
  const service = state.service();
  expect((await service.reconcileSuspensions()).failed).toBe(1);
  const row = await state.read();
  expect(row.error).toBe("safe");
  expect(await service.view(row)).toMatchObject({
    errorCode: "NO_ELIGIBLE_NODE", details: { params: { reason: "NODE" } },
  });
  const newer = await service.view({ ...row, revision: row.revision + 1 });
  expect(newer.errorCode).toBe("SANDBOX_OPERATION_FAILED");
  expect(newer).not.toHaveProperty("details");
  expect(await service.view({ ...row, error: null })).not.toHaveProperty("errorCode");
});

test("worker preserves only approved Cluster rejection reasons for the matching create attempt", async () => {
  let response: Response;
  let posts = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { posts++; return response; } });
  const cluster = createCluster({ url: server.url, key: "fixture", relaySecret: "fixture", poolId: "pool", cpu: 1, memoryMb: 512, diskGb: 1 });
  try {
    for (const [status, code, reason, expected, subtype] of [
      [409, "NO_CAPACITY", "NO_SLOT", "NO_ELIGIBLE_NODE", "NODE_SLOTS"],
      [409, "NO_CAPACITY", "NO_RESOURCES", "NO_ELIGIBLE_NODE", "NODE_RESOURCES"],
      [409, "NO_CAPACITY", "IMAGE_PULL", "NO_ELIGIBLE_NODE", "NODE"],
      [502, "CREATE_FAILED", "IMAGE_PULL", "SANDBOX_IMAGE_PULL_FAILED"],
      [502, "CREATE_FAILED", "START_FAILED", "SANDBOX_START_FAILED"],
      [409, "CREATE_FAILED", "ACCOUNT_CHANGED", "SANDBOX_CREATE_REJECTED"],
      [504, "CREATE_FAILED", "IMAGE_PULL", "SANDBOX_RUNTIME_REQUEST_FAILED"],
    ] as const) {
      response = Response.json({ error: { code, message: "DO_NOT_ECHO", details: { params: { reason, token: "DO_NOT_ECHO" } } } }, { status });
      const f = fixture();
      const state = worker({ ...f.row(), operation: "start", expiresAt: new Date(Date.now() + 300000) }, f.api, cluster.create);
      const service = state.service();
      const before = posts;
      expect((await service.reconcileSuspensions()).failed).toBe(1);
      const row = await state.read();
      const view = await service.view(row);
      expect(posts).toBe(before + 1);
      expect(row.createPending).toBe(status === 504);
      expect(!!row.instanceId).toBe(status === 504);
      expect(view.errorCode).toBe(expected);
      expect("details" in view ? view.details : undefined).toEqual(subtype ? { params: { reason: subtype } } : undefined);
      expect(JSON.stringify(view)).not.toContain("DO_NOT_ECHO");
      expect((await state.service().view(row)).errorCode).toBe("SANDBOX_OPERATION_FAILED");
    }
  } finally { await server.stop(true); }
});

test("lost helper create recovers from durable business state and completed cleanup stays idempotent", async () => {
  const f = fixture();
  await expect(f.run()).rejects.toThrow("lost native create reply");
  expect(f.row().cleanup?.phase).toBe("locating");
  expect(await f.run()).toBe(true);
  expect(f.row().cleanup?.phase).toBe("done");
  expect(await f.run()).toBe(true);
  expect(f.controls).toMatchObject({ creates: 1, proofs: 1, deleted: true });
});

test("a confirmed absent helper may retry with the operator's current maintenance image", async () => {
  const f = fixture();
  await expect(f.run()).rejects.toThrow();
  f.controls.empty = true;
  expect(await f.run()).toBe(false);
  f.controls.loseCreate = false;
  expect(await f.run("trusted:replacement")).toBe(true);
  expect(f.images).toEqual(["trusted:test", "trusted:replacement"]);
});

test("a forged cleanup proof never deletes the helper or confirms data erasure", async () => {
  const f = fixture(); f.controls.loseCreate = false; f.controls.forged = true;
  await expect(f.run()).rejects.toThrow();
  expect(f.row().cleanup?.phase).toBe("ready");
  expect(f.controls.deleted).toBe(false);
});

test("an ambiguous native attempt never receives an erase request", async () => {
  const f = fixture();
  await expect(f.run()).rejects.toThrow();
  f.controls.duplicate = true;
  await expect(f.run()).rejects.toThrow();
  expect(f.controls.proofs).toBe(0);
});

test("changing the data node configuration leaves the original cleanup intent intact", async () => {
  const f = fixture();
  await expect(f.run()).rejects.toThrow();
  const original = f.row().cleanup;
  f.controls.root = "/other";
  await expect(f.run()).rejects.toThrow();
  expect(f.row().cleanup).toEqual(original);
  expect(f.controls.proofs).toBe(0);
});
