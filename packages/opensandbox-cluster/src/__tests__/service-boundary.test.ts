import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { opensandboxServer } from "../db/schema";
import { fixture, input } from "./managed-fixture";

test("Cluster exposes no application workspace state or bootstrap policy", async () => {
  const f = fixture();
  const app = createAppWithDatabase(f.config, f.db, f.sqlite);
  const response = await app.handle(
    new Request("http://cluster/api/v2/platform/default-pool", {
      method: "POST",
      headers: { authorization: "Bearer test-key", "content-type": "application/json" },
      body: JSON.stringify({ pool_id: "p" }),
    }),
  );
  expect(response.status).toBe(404);
  expect(
    f.sqlite.query("SELECT name FROM sqlite_master WHERE type='table' AND name='workspace_cleanup'").all(),
  ).toEqual([]);
  expect(
    f.sqlite
      .query("PRAGMA table_info(sandbox_pool)")
      .all()
      .some((column: any) => column.name === "default_max_sandboxes"),
  ).toBe(false);
});

test("managed leases and count capacity come from caller configuration", async () => {
  const f = fixture();
  f.pools.create({ id: "plain", name: "Caller pool" });
  const node = {
    id: "plain-node",
    pool_id: "plain",
    name: "Caller node",
    base_url: "http://node",
    workspace_root: "/volume",
    api_key: "test",
  };
  expect(() => f.servers.create(node)).toThrow("max_sandboxes");
  f.servers.create({ ...node, max_sandboxes: 2 });
  f.db.update(opensandboxServer).set({ healthStatus: "healthy" }).run();
  await expect(f.lifecycle.create("plain", input("no-lease"))).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const created = await f.lifecycle.create("plain", { ...input("configured"), lease_seconds: 120 });
  expect(created.state).toBe("active");
});
