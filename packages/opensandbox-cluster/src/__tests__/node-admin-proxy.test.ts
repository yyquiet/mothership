import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { opensandboxServer, opensandboxTunnelConnection } from "../db/schema";
import { fixture } from "./managed-fixture";

test("reapplying the same credentials preserves the configuration validator", () => {
  const f = fixture();
  const original = f.servers.configurationEtag("n");
  f.servers.update("n", { api_key: "test", name: "Renamed" });
  expect(f.servers.configurationEtag("n")).toBe(original);
  f.servers.update("n", { api_key: "rotated" });
  expect(f.servers.configurationEtag("n")).not.toBe(original);
});

test("native redirects never forward node credentials to a second destination", async () => {
  let redirectedCalls = 0;
  const destination = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      redirectedCalls++;
      return Response.json({ id: "wrong-node" });
    },
  });
  const node = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response(null, { status: 307, headers: { location: destination.url.href } });
    },
  });
  const f = fixture();
  f.servers.update("n", { base_url: node.url.origin });
  const app = createAppWithDatabase(f.config, f.db, f.sqlite);
  const headers = { authorization: "Bearer test-key" };
  try {
    const info = await app.handle(new Request("http://cluster/api/v1/servers/n", { headers }));
    const response = await app.handle(
      new Request("http://cluster/api/v1/servers/n/proxy/v1/sandboxes", {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "x-cluster-native-admin": "true",
          "if-match": info.headers.get("etag")!,
        },
        body: JSON.stringify({ image: { uri: "generic:utility" } }),
      }),
    );
    expect(response.status).toBe(307);
    expect(redirectedCalls).toBe(0);
  } finally {
    await node.stop(true);
    await destination.stop(true);
  }
});

test("service node administration is fenced by node configuration and strips control credentials", async () => {
  let forwarded = 0;
  const f = fixture();
  const app = createAppWithDatabase(f.config, f.db, f.sqlite, {
    fetch: Object.assign(
      async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBeNull();
        expect(headers.get("x-cluster-native-admin")).toBeNull();
        expect(headers.get("if-match")).toBeNull();
        expect(headers.get("open-sandbox-api-key")).toBe("test");
        forwarded++;
        return Response.json({ id: "native-utility" });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const headers = { authorization: "Bearer test-key", "content-type": "application/json" };
  const info = await app.handle(new Request("http://cluster/api/v1/servers/n", { headers }));
  const tag = info.headers.get("etag");
  expect(tag).toMatch(/^"[a-f0-9]{64}"$/);
  const request = (extra: Record<string, string>) =>
    app.handle(
      new Request("http://cluster/api/v1/servers/n/proxy/v1/sandboxes", {
        method: "POST",
        headers: { ...headers, ...extra },
        body: JSON.stringify({ image: { uri: "generic:utility" } }),
      }),
    );
  expect((await request({})).status).toBe(403);
  expect((await request({ "x-cluster-native-admin": "true" })).status).toBe(412);
  expect((await request({ "x-cluster-native-admin": "true", "if-match": tag!, origin: "http://browser" })).status).toBe(
    403,
  );
  expect((await request({ "x-cluster-native-admin": "true", "if-match": tag! })).status).toBe(200);
  f.servers.update("n", { workspace_root: "/other-root" });
  expect((await request({ "x-cluster-native-admin": "true", "if-match": tag! })).status).toBe(412);
  expect(forwarded).toBe(1);
});

test("node administration rechecks its validator after asynchronous tunnel recovery", async () => {
  const f = fixture();
  f.db.update(opensandboxServer).set({ transportMode: "tunnel", routeHost: "n.tunnel" }).run();
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  let forwarded = 0;
  const app = createAppWithDatabase(f.config, f.db, f.sqlite, {
    fetch: Object.assign(
      async () => {
        forwarded++;
        return Response.json({ id: "unexpected" });
      },
      { preconnect: fetch.preconnect },
    ),
    recoverTunnel: async () => {
      entered.resolve();
      await resume.promise;
      const now = Date.now();
      f.db
        .insert(opensandboxTunnelConnection)
        .values({
          serverId: "n",
          frpRunId: "run",
          status: "connected",
          healthStatus: "healthy",
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      return true;
    },
  });
  const headers = { authorization: "Bearer test-key" };
  const info = await app.handle(new Request("http://cluster/api/v1/servers/n", { headers }));
  const request = app.handle(
    new Request("http://cluster/api/v1/servers/n/proxy/v1/sandboxes", {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        "x-cluster-native-admin": "true",
        "if-match": info.headers.get("etag")!,
      },
      body: JSON.stringify({ image: { uri: "generic:utility" } }),
    }),
  );
  await entered.promise;
  f.servers.update("n", { workspace_root: "/changed" });
  resume.resolve();
  expect((await request).status).toBe(412);
  expect(forwarded).toBe(0);
});
