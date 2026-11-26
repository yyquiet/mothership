import { afterEach, describe, expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { createDatabase } from "../db/client";
import { migrateConnection } from "../db/migrate";
import type { ClusterConfig } from "../types";

const opened: ReturnType<typeof createDatabase>[] = [];
afterEach(() => {
  for (const connection of opened.splice(0)) connection.sqlite.close();
});

/** Exercises the public pool contract with real SQLite persistence and routes. */
function fixture() {
  const connection = createDatabase(":memory:");
  opened.push(connection);
  migrateConnection(connection.db, connection.sqlite);
  const config: ClusterConfig = {
    port: 8080,
    host: "127.0.0.1",
    databasePath: ":memory:",
    clusterServiceApiKey: "test-key",
    serverApiKeyEncryptionKey: new Uint8Array(32),
    proxyConnectTimeoutMs: 3000,
    proxyResponseTimeoutMs: 120000,
    frpPluginPort: 8081,
    frpPublicAddress: "cluster.example",
    frpBindPort: 7000,
    frpInternalUrl: "http://frps:7080",
    frpToken: "test-frp",
    frpConnectionStaleMs: 40000,
    frpHealthIntervalMs: 30000,
  };
  const app = createAppWithDatabase(config, connection.db, connection.sqlite);
  const call = (path: string, method = "GET", body?: unknown) =>
    app.handle(
      new Request(`http://localhost/api/v1${path}`, {
        method,
        headers: { Authorization: "Bearer test-key", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  return { ...connection, call };
}

describe("generic pool tags", () => {
  test("persists arbitrary tags, replaces them explicitly, and preserves them on unrelated updates", async () => {
    const f = fixture();
    const created = await f.call("/pools", "POST", {
      id: "labeled",
      name: "Labeled",
      tags: ["purpose:build", "env:prod", "env:prod"],
    });
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ tags: ["purpose:build", "env:prod"] });
    await f.call("/pools/labeled", "PUT", { name: "Renamed" });
    expect(await (await f.call("/pools/labeled")).json()).toMatchObject({
      name: "Renamed",
      tags: ["purpose:build", "env:prod"],
    });
    await f.call("/pools/labeled", "PUT", { tags: ["arbitrary:new-value"] });
    expect(await (await f.call("/pools")).json()).toMatchObject([{ tags: ["arbitrary:new-value"] }]);
    await f.call("/pools/labeled", "PUT", { tags: [] });
    expect(await (await f.call("/pools/labeled")).json()).toMatchObject({ tags: [] });
  });

  test("distinguishes pre-tags records from newly created untagged pools", async () => {
    const f = fixture();
    f.sqlite.exec(
      "INSERT INTO sandbox_pool(id,name,status,created_at,updated_at) VALUES ('legacy','Legacy','active',1,1)",
    );
    await f.call("/pools", "POST", { id: "new", name: "New" });
    expect(await (await f.call("/pools/legacy")).json()).toMatchObject({ tags: null });
    expect(await (await f.call("/pools/new")).json()).toMatchObject({ tags: [] });
  });

  test.each(
    [null, "tag", [1], [""], ["x".repeat(65)], ["a\nsecret"], Array.from({ length: 33 }, (_, n) => String(n))].map(
      (tags) => ({ tags }),
    ),
  )("rejects malformed or unbounded tags without changing the pool: %j", async ({ tags }) => {
    const f = fixture();
    await f.call("/pools", "POST", { id: "p", name: "Pool", tags: ["retained"] });
    expect((await f.call("/pools/p", "PUT", { tags })).status).toBe(400);
    expect(await (await f.call("/pools/p")).json()).toMatchObject({ tags: ["retained"] });
    expect((await f.call("/pools", "POST", { id: "bad", name: "Bad", tags })).status).toBe(400);
  });
});
