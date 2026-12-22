import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { opensandboxServer, sandboxBinding, sandboxPool } from "../db/schema";
import { startClusterApi } from "../websocket-proxy";
import { fixture, input } from "./managed-fixture";

test.each([
  "count",
  "resources",
])("binds an authenticated %s WebSocket to the assigned native sandbox and preserves frames", async (mode) => {
  const credentials: string[] = [];
  const node = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (new URL(request.url).pathname !== "/v1/sandboxes/native-1/proxy/3080/api/remote.mux")
        return new Response(null, { status: 404 });
      if (request.headers.get("Authorization")) return new Response(null, { status: 400 });
      expect(request.headers.get("x-application-session")).toBe("application-session");
      expect(request.headers.get("cookie")).toBeNull();
      credentials.push(request.headers.get("OPEN-SANDBOX-API-KEY") ?? "");
      if (!server.upgrade(request)) return new Response(null, { status: 400 });
    },
    websocket: {
      maxPayloadLength: 100 * 1024 * 1024,
      backpressureLimit: 100 * 1024 * 1024,
      message(ws, message) {
        ws.send(message);
      },
    },
  });
  const { db, sqlite, config, servers, lifecycle, pools } = fixture();
  if (mode === "count") {
    db.update(sandboxPool).set({ schedulingMode: "count" }).run();
    db.update(opensandboxServer)
      .set({ maxSandboxes: 10, cpuCapacity: null, memoryCapacityMb: null, diskCapacityGb: null, gpuCapacity: null })
      .run();
  }
  db.update(opensandboxServer).set({ baseUrl: node.url.origin }).run();
  await lifecycle.create("p", input("member-instance"));
  servers.update("n", { status: "draining" });
  pools.update("p", { status: "disabled" });
  const app = createAppWithDatabase(config, db, sqlite, { lifecycle });
  const api = startClusterApi(config, app, db, servers, { hostname: "127.0.0.1", port: 0 });
  const path = "/api/v1/sandboxes/member-instance/ws/3080/api/remote.mux";
  const socketUrl = new URL(path, api.url);
  socketUrl.protocol = "ws:";
  const authorization = { Authorization: "Bearer test-key" };
  const upgrade = { Connection: "Upgrade", Upgrade: "websocket" };
  try {
    expect((await fetch(new URL(path, api.url), { headers: upgrade })).status).toBe(401);
    expect(
      (
        await fetch(new URL(path.replace("member-instance", "other"), api.url), {
          headers: { ...authorization, ...upgrade },
        })
      ).status,
    ).toBe(404);
    const refused = await fetch(new URL(path, api.url), { headers: authorization });
    expect(refused.status).toBe(426);
    expect(await refused.json()).toEqual({
      error: { code: "WS_UPGRADE_REQUIRED", message: "WebSocket upgrade required" },
    });
    const ws = new WebSocket(socketUrl, {
      headers: { ...authorization, "x-application-session": "application-session", Cookie: "control-session=private" },
    });
    ws.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => {
      const frames = [
        "001",
        new Uint8Array([1, 0, 255]),
        "x".repeat(8 * 1024 * 1024),
        "x".repeat(32 * 1024 * 1024),
        new Uint8Array(8 * 1024 * 1024).fill(7),
        "after-snapshot",
      ];
      let index = 0;
      ws.addEventListener("open", () => ws.send(frames[index]!));
      const received = (event: MessageEvent) => {
        try {
          const expected = frames[index]!;
          if (typeof expected === "string") expect(event.data).toBe(expected);
          else expect(new Uint8Array(event.data)).toEqual(expected);
          if (++index < frames.length) ws.send(frames[index]!);
          else {
            ws.removeEventListener("message", received);
            resolve();
          }
        } catch (error) {
          reject(error);
        }
      };
      ws.addEventListener("message", received);
      ws.addEventListener(
        "close",
        () => {
          if (index < frames.length) reject(new Error("proxy closed during snapshot delivery"));
        },
        { once: true },
      );
      ws.addEventListener("error", () => reject(new Error("proxy connection failed")));
    });
    expect(credentials).toEqual(["test"]);
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (event) => resolve(event.code), { once: true }),
    );
    db.update(sandboxBinding)
      .set({ expiresAt: Date.now() - 1 })
      .run();
    expect(await closed).toBe(1008);
  } finally {
    await api.stop(true);
    await node.stop(true);
  }
});
