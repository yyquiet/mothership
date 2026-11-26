import { expect, test } from "bun:test";
import type { Workspace } from "../../types";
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
  return { controls, images, run, row: () => row };
}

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
