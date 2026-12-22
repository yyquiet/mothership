import { expect, test } from "bun:test";
import { prepareHandoff } from "./handoff";
import { createWorkbench } from "../gateway";
import { relayKey } from "@mothership/sandboxes";
import { IdentityError } from "@mothership/identity";

test("cloud readiness isolates upstream credentials and only polls a starting relay", async () => {
  const id = crypto.randomUUID();
  const org = crypto.randomUUID();
  let status = 401, marked = true;
  const cluster = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    Response.json({ error: { code: "ACCOUNT_CHANGED", message: "private-marker" } },
      { status, headers: marked ? { "X-Cluster-Error": "true" } : {} }) });
  const workbench = createWorkbench({ platformOrigin: new URL("http://localhost"),
    identity: { actor: async () => ({ userId: "member", email: "member@example.test", name: "Member", platformAdmin: false }) },
    workspaces: {
      ownedTarget: async () => ({ instanceId: id, providerId: "native", memberId: id, expiresAt: new Date(Date.now() + 60000) }),
      adminTarget: async () => { throw new Error("unexpected admin access"); },
    },
    cluster: { url: cluster.url, key: "fixture" }, port: 0, domain: "localhost", secure: false, relaySecret: "fixture",
  });
  const check = async (expected: number, code: string) => {
    const response = await workbench.plugin.handle(new Request(`http://localhost/api/organizations/${org}/sandboxes/${id}/connect`,
      { method: "POST", headers: { Cookie: "session=member" } }));
    expect(response.status).toBe(expected);
    expect(await response.json()).toEqual({ code, error: expect.not.stringContaining("private-marker") });
  };
  try {
    await check(502, "WORKBENCH_UPSTREAM_AUTH_FAILED");
    status = 503;
    await check(503, "RELAY_UNREACHABLE");
    marked = false;
    await check(425, "DSH_STARTING");
    status = 403;
    await check(502, "WORKBENCH_UPSTREAM_AUTH_FAILED");
    status = 504;
    await check(503, "RELAY_UNREACHABLE");
  } finally { await cluster.stop(true); }
  await check(503, "RELAY_UNREACHABLE");
});

test.each([
  { reason: "revocation", transportFailure: false, status: 401, closeCode: 1008 },
  { reason: "identity transport failure", transportFailure: true, status: 502, closeCode: 1011 },
])("workbench preserves quiet event streams and closes browser connections after $reason", async ({ transportFailure, status, closeCode }) => {
  const id = crypto.randomUUID();
  const orgId = crypto.randomUUID();
  const secret = "workbench-gateway-integration";
  let ready = false;
  let suspended = false;
  let identityUnavailable = false;
  let lookupError: Error | undefined;
  const target = { instanceId: crypto.randomUUID(), providerId: "native", memberId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60_000) };
  let streamTimer: ReturnType<typeof setTimeout> | undefined;
  const cluster = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (request.headers.get("Authorization") !== "Bearer fixture" ||
        request.headers.get("X-Mothership-Relay-Key") !== relayKey(secret, target.instanceId))
        return new Response(null, { status: 401 });
      if (path.endsWith("/__mothership/ready")) return new Response(null, { status: ready ? 204 : 503 });
      if (path.endsWith("/__mothership/session")) return Response.json({ cookie: "dsh-auth-fixture=never-browser" });
      if (request.headers.get("X-Mothership-DSH-Cookie") !== "dsh-auth-fixture=never-browser")
        return new Response(null, { status: 403 });
      if (path.endsWith("/plugins/events")) return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: connected\n\n"));
          streamTimer = setTimeout(() => {
            controller.enqueue(new TextEncoder().encode("data: still-connected\n\n"));
            controller.close();
          }, 15_000);
        },
        cancel() { clearTimeout(streamTimer); },
      }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
      if (path.endsWith("/ws/3080/api/remote.mux")) {
        if (server.upgrade(request)) return;
        return new Response(null, { status: 400 });
      }
      return new Response("native DSH", { headers: { "Set-Cookie": "dsh-auth-fixture=never-browser" } });
    },
    websocket: { maxPayloadLength: 100 * 1024 * 1024, backpressureLimit: 100 * 1024 * 1024,
      message(socket, frame) { socket.send(frame); } },
  });
  const listen = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = listen.port!;
  await listen.stop(true);
  const workbench = createWorkbench({ platformOrigin: new URL("http://localhost"),
    identity: { actor: async (headers) => {
      if (identityUnavailable) throw new Error("identity backend unavailable");
      return !suspended && headers.get("cookie") === "session=member" ?
        { userId: "member", email: "member@example.test", name: "Member", platformAdmin: false } : null;
    } },
    workspaces: {
      ownedTarget: async (_, org, workspace) => {
        if (lookupError) throw lookupError;
        return org === orgId && workspace === id ? target : null;
      },
      adminTarget: async () => { throw new Error("Admin actions not used in a member handoff"); },
    },
    cluster: { url: cluster.url, key: "fixture" }, port, domain: "localhost", secure: false, relaySecret: secret,
  });
  const gateway = workbench.start({ hostname: "127.0.0.1", port });
  let socket: WebSocket | undefined;
  try {
    const connect = () => workbench.plugin.handle(new Request(`http://localhost/api/organizations/${orgId}/sandboxes/${id}/connect`, {
      method: "POST", headers: { Cookie: "session=member" },
    }));
    lookupError = new Error("lookup failed");
    expect((await connect()).status).toBe(503);
    lookupError = new IdentityError(403, "member disabled");
    expect((await connect()).status).toBe(404);
    lookupError = undefined;
    expect((await connect()).status).toBe(425);
    ready = true;
    const response = await connect();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    const gatewayUrl = `http://127.0.0.1:${port}`;
    const { url: host, input } = await prepareHandoff(gatewayUrl, result);
    const second = await prepareHandoff(gatewayUrl, await (await connect()).json());
    const mixed = await fetch(gatewayUrl + "/_handoff", { ...input, headers: second.input.headers });
    expect(mixed.status).toBe(401);
    suspended = true;
    const revoked = await fetch(gatewayUrl + "/_handoff", second.input);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.has("set-cookie")).toBe(false);
    suspended = false;
    const origin = host.origin;
    const headersOnly = { Host: host.host, Origin: origin };
    const copied = await fetch(gatewayUrl + "/_handoff?lang=zh", { headers: { Host: host.host } });
    expect(copied.headers.has("set-cookie")).toBe(false);
    expect(await copied.text()).not.toContain("location.hash");
    const post = (headers: Record<string, string>, body: BodyInit) => fetch(gatewayUrl + "/_handoff", { headers, method: "POST", body });
    expect((await post({ ...headersOnly, Origin: "https://other.test" }, new URLSearchParams({ ticket: result.ticket }))).status).toBe(403);
    for (const body of [result.ticket, input.body]) {
      const denied = await post(headersOnly, body);
      expect(denied.status).toBe(401);
      expect(denied.headers.has("set-cookie")).toBe(false);
    }
    expect((await post({ ...input.headers, Origin: "http://other.test" }, input.body)).status).toBe(403);
    const exchanged = await fetch(gatewayUrl + "/_handoff", input);
    expect(exchanged.status).toBe(204);
    expect((await fetch(gatewayUrl + "/_handoff", input)).status).toBe(401);
    const cookie = exchanged.headers.get("set-cookie")!.split(";")[0]!;
    const headers = { ...headersOnly, Cookie: cookie };
    const page = await fetch(gatewayUrl, { headers });
    expect(await page.text()).toBe("native DSH");
    expect(page.headers.get("Set-Cookie")).toBeNull();
    lookupError = new Error("workspace lookup unavailable");
    expect((await fetch(gatewayUrl, { headers })).status).toBe(401);
    lookupError = undefined;
    expect((await fetch(gatewayUrl, { headers: { ...headers, Host: `${crypto.randomUUID()}.localhost:${port}` }, redirect: "manual" })).status).toBe(403);
    const events = await fetch(gatewayUrl + "/plugins/events", { headers: { ...headers, Accept: "text/event-stream" } });
    expect(await events.text()).toContain("data: still-connected");
    const Client = WebSocket as typeof WebSocket & (new (url: string, options: { headers: Record<string, string> }) => WebSocket);
    socket = new Client(`ws://127.0.0.1:${port}/api/remote.mux`, { headers });
    const browser = socket;
    await new Promise<void>((resolve, reject) => {
      const frames = ["001", "session-snapshot:" + "x".repeat(8 * 1024 * 1024),
        "x".repeat(32 * 1024 * 1024), "after-snapshot"];
      let index = 0;
      browser.addEventListener("open", () => browser.send(frames[index]!), { once: true });
      const received = ({ data }: MessageEvent) => {
        try {
          expect(data).toBe(frames[index]);
          if (++index < frames.length) browser.send(frames[index]!);
          else { browser.removeEventListener("message", received); resolve(); }
        } catch (error) { reject(error); }
      };
      browser.addEventListener("message", received);
      browser.addEventListener("close", () => { if (index < frames.length) reject(new Error("Member WebSocket closed during snapshot delivery")); }, { once: true });
      browser.addEventListener("error", () => reject(new Error("Member WebSocket failed")), { once: true });
    });
    const close = new Promise<number>((resolve) => browser.addEventListener("close", (event) => resolve(event.code), { once: true }));
    identityUnavailable = transportFailure;
    suspended = !transportFailure;
    expect(await close).toBe(closeCode);
    expect((await fetch(gatewayUrl, { headers })).status).toBe(status);
  } finally {
    clearTimeout(streamTimer);
    socket?.close();
    await gateway.stop();
    await cluster.stop(true);
  }
}, 25_000);
