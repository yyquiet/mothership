import { test, expect } from "bun:test";
import { dshWorkbenchConnectionPath } from "@mothership/dsh-integration/contracts";
import { redisSessionStore } from "../session-store";
import { createWorkbenchSessions } from "../sessions";
import { createWorkbench } from "../gateway";
import { prepareHandoff } from "./handoff";

const redisUrl = process.env.MOTHERSHIP_TEST_REDIS_URL;
const fixtureCookie = async (header: string) => header;

test.skipIf(!redisUrl)("relay cookie restores HTTP and WebSocket access after gateway replacement and still checks revocation", async () => {
  const workspace = crypto.randomUUID(), organization = crypto.randomUUID(), relaySecret = crypto.randomUUID();
  let revoked = false;
  const target = { instanceId: crypto.randomUUID(), providerId: "native", memberId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60_000) };
  const cluster = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/__mothership/ready")) return new Response(null, { status: 204 });
      if (path.endsWith("/__mothership/session")) return Response.json({ cookie: "dsh-auth-fixture=native" });
      if (path.endsWith("/api/remote.mux") && server.upgrade(request)) return;
      return new Response("workspace");
    },
    websocket: { message(socket, message) { socket.send(message); } },
  });
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  const create = (redisEndpoint = redisUrl) => createWorkbench({
    platformOrigin: new URL("http://localhost"), port, domain: "localhost", secure: false, relaySecret,
    relayStore: redisSessionStore(redisEndpoint!, relaySecret, fixtureCookie),
    identity: { actor: async headers => !revoked && headers.get("cookie") === "identity=original" ?
      { userId: "member", name: "Member", email: "member@example.test", platformAdmin: false } : null },
    workspaces: {
      ownedTarget: async (_, org, id) => org === organization && id === workspace ? target : null,
      adminTarget: async () => { throw Error("unexpected"); },
    },
    cluster: { url: cluster.url, key: "fixture" },
  });
  const address = { hostname: "127.0.0.1", port };
  const app = create();
  let gateway = app.start(address);
  const base = "http://127.0.0.1:" + port;
  try {
    const result = await app.plugin.handle(new Request(`http://localhost/api/organizations/${organization}/sandboxes/${workspace}/connect`,
      { method: "POST", headers: { Cookie: "identity=original" } }));
    const { url, input } = await prepareHandoff(base, await result.json());
    const exchange = await fetch(base + "/_handoff", input);
    expect(exchange.status).toBe(204);
    const headers = { Host: url.host, Origin: url.origin, Cookie: exchange.headers.get("set-cookie")!.split(";")[0]! };
    const check = () => fetch(base + dshWorkbenchConnectionPath, { headers });
    expect((await check()).status).toBe(200);
    await gateway.stop();
    gateway = create("redis://127.0.0.1:1").start(address);
    const unavailable = await check();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ error: { code: "WORKBENCH_LOOKUP_FAILED" } });
    expect((await fetch(base, { headers })).status).toBe(503);
    await gateway.stop();
    gateway = create().start(address);
    expect((await check()).status).toBe(200);
    expect(await (await fetch(base, { headers })).text()).toBe("workspace");
    expect((await fetch(base + "/_handoff", input)).status).toBe(401);
    const Client = WebSocket as typeof WebSocket & (new (url: string, options: { headers: Record<string, string> }) => WebSocket);
    const socket = new Client(`ws://127.0.0.1:${port}/api/remote.mux`, { headers });
    try {
      const response = await new Promise<unknown>((resolve, reject) => {
        socket.onopen = () => socket.send("restored");
        socket.onmessage = event => resolve(event.data);
        socket.onclose = () => reject(Error("socket closed"));
      });
      expect(response).toBe("restored");
    } finally { socket.close(); }
    revoked = true;
    expect((await check()).status).toBe(401);
  } finally {
    await gateway.stop();
    await cluster.stop(true);
  }
});

test.skipIf(!redisUrl)("restored local relay stays bound to its host, signing secret and original deadline", async () => {
  const secret = crypto.randomUUID();
  let now = Date.now();
  const sessions = (key = secret) => createWorkbenchSessions(() => now, 1, redisSessionStore(redisUrl!, key, fixtureCookie));
  const original = sessions(), replacement = sessions(), rotated = sessions(crypto.randomUUID());
  const workspaceId = crypto.randomUUID(), originId = crypto.randomUUID(), host = "l-" + originId;
  const entry = { workspaceId, organizationId: "org", userId: "user", identityCookie: "private", login: { id: "login", tokenDigest: "digest" },
    localBinding: { workspaceId, originId, organizationId: "org", memberId: "member", userId: "user", workbenchName: "device",
      membershipGeneration: crypto.randomUUID(), bindingGeneration: 1, credentialEpoch: crypto.randomUUID() } };
  try {
    const { selector, proof } = original.bind(original.issue(entry)!, host)!;
    const [token, again] = await Promise.all([original.redeem(selector, host, proof), original.redeem(selector, host, proof)]);
    expect(token).toBeTruthy();
    expect(again).toBeNull();
    const upload = original.issueProof(token!, host, "upload")!;
    const next = replacement.bind(replacement.issue(entry)!, host)!;
    expect(await replacement.redeem(next.selector, host, next.proof)).toBeNull();
    expect(replacement.pending(next.selector, host, next.proof)).toBeTruthy();
    await rotated.restore(token!, host);
    expect(rotated.read(token!, host)).toBeNull();
    await replacement.restore(token!, workspaceId);
    expect(replacement.read(token!, host)).toBeNull();
    now += 12 * 60 * 60_000 - 1;
    await replacement.restore(token!, host);
    expect(replacement.read(token!, host)).toMatchObject(entry);
    expect(replacement.direct.read(token!, host)).toBeNull();
    expect(replacement.proofSession(upload, workspaceId, "upload", originId)).toBeNull();
    now++;
    await replacement.restore(token!, host);
    expect(replacement.read(token!, host)).toBeNull();
  } finally { original.close(); replacement.close(); rotated.close(); }
});

test("a failed shared write never issues a session or allows replay", async () => {
  let token = "";
  const sessions = createWorkbenchSessions(Date.now, 1, {
    async save(value) { token = value; throw Error("unavailable"); },
    async load() { return null; },
    close() {},
  });
  const entry = { workspaceId: "cloud", organizationId: "org", identityCookie: "login" };
  const { selector, proof } = sessions.bind(sessions.issue(entry)!, "cloud")!;
  await expect(sessions.redeem(selector, "cloud", proof)).rejects.toThrow("unavailable");
  expect(sessions.read(token, "cloud")).toBeNull();
  expect(await sessions.redeem(selector, "cloud", proof)).toBeNull();
  expect(sessions.issue(entry)).toBeTruthy();
});
