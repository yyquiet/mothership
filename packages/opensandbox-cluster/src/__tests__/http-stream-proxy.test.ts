import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { OpenSandboxHttpClient } from "../clients/opensandbox-http-client";
import { opensandboxServer } from "../db/schema";
import { startClusterApi } from "../websocket-proxy";
import { fixture, input } from "./managed-fixture";

test("authenticated HTTP proxy preserves quiet event streams beyond the server idle timeout", async () => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const node = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: connected\n\n"));
            timer = setTimeout(() => {
              controller.enqueue(new TextEncoder().encode("data: still-connected\n\n"));
              controller.close();
            }, 15_000);
          },
          cancel() {
            clearTimeout(timer);
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  });
  const { db, sqlite, config, servers, lifecycle } = fixture();
  await lifecycle.create("p", input("stream-instance"));
  db.update(opensandboxServer).set({ baseUrl: node.url.origin }).run();
  const app = createAppWithDatabase(config, db, sqlite, { lifecycle, fetch: Bun.fetch });
  const api = startClusterApi(config, app, db, servers, { hostname: "127.0.0.1", port: 0 });
  const url = new URL("/api/v1/sandboxes/stream-instance/proxy/v1/sandboxes/native-1/proxy/8080/events", api.url);
  try {
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, { headers: { Authorization: "Bearer test-key" } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("data: connected\n\ndata: still-connected\n\n");
  } finally {
    clearTimeout(timer);
    await api.stop(true);
    await node.stop(true);
  }
}, 25_000);

test.each([
  "text/event-stream",
  "application/json",
])("keeps the response deadline for %s appropriate to its lifetime", async (contentType) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const node = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("first"));
            timer = setTimeout(() => {
              controller.enqueue(new TextEncoder().encode("last"));
              controller.close();
            }, 300);
          },
          cancel() {
            clearTimeout(timer);
          },
        }),
        { headers: { "Content-Type": contentType } },
      ),
  });
  const client = new OpenSandboxHttpClient(100, 100, Bun.fetch);
  try {
    const response = await client.request(node.url.origin, "test", new Request("http://cluster/events"), "/events");
    if (contentType === "text/event-stream") {
      expect(await response.text()).toBe("firstlast");
      const controller = new AbortController();
      const cancellable = await client.request(
        node.url.origin,
        "test",
        new Request("http://cluster/events", {
          signal: controller.signal,
        }),
        "/events",
      );
      const reader = cancellable.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      controller.abort();
      await expect(reader.read()).rejects.toThrow();
    } else await expect(response.text()).rejects.toThrow();
  } finally {
    clearTimeout(timer);
    await node.stop(true);
  }
});

test("ordinary mutation responses retain their original cancellation semantics", async () => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const node = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("created:"));
            timer = setTimeout(() => {
              controller.enqueue(new TextEncoder().encode("native-1"));
              controller.close();
            }, 100);
          },
          cancel() {
            clearTimeout(timer);
          },
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
  });
  const client = new OpenSandboxHttpClient(100, 1000, Bun.fetch);
  const controller = new AbortController();
  try {
    const response = await client.request(
      node.url.origin,
      "test",
      new Request("http://cluster/create", {
        method: "POST",
        signal: controller.signal,
      }),
      "/create",
    );
    controller.abort();
    expect(await response.text()).toBe("created:native-1");
  } finally {
    clearTimeout(timer);
    await node.stop(true);
  }
});
