import { prepareHandoff } from "./handoff";
import { workbenchIdentityFixture } from "@mothership/identity/testing";
import { expect, test } from "bun:test";
import { createWorkbench } from "../gateway";
import { createWorkbenchSessions } from "../sessions";
import { createPluginsModule, type PluginUploadProof } from "@mothership/plugins";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createS3ObjectStore } from "@mothership/oss";
import { openDatabase } from "../../db/database";
import { temporaryDatabase } from "../../__tests__/temporary-database";
import { enterpriseFixture } from "../../__tests__/enterprise-fixture";

test("proofs expire after ten minutes and only resolve the issuing workspace session and upload", async () => {
  let now = Date.now();
  const sessions = createWorkbenchSessions(() => now);
  const workspace = crypto.randomUUID();
  const { selector, proof: browserProof } = sessions.bind(
    sessions.issue({ workspaceId: workspace, organizationId: "org", identityCookie: "original" })!,
    workspace,
  )!;
  const session = (await sessions.redeem(selector, workspace, browserProof))!;
  const upload = crypto.randomUUID();
  const proof = sessions.issueProof(session, workspace, upload)!;
  expect(proof).not.toBe(session);
  expect(sessions.proofSession("unknown", workspace, upload)).toBeNull();
  expect(sessions.proofSession(proof, crypto.randomUUID(), upload)).toBeNull();
  expect(sessions.proofSession(proof, workspace, crypto.randomUUID())).toBeNull();
  expect(sessions.proofSession(proof, workspace, upload)?.identityCookie).toBe("original");
  now += 600_000;
  expect(sessions.proofSession(proof, workspace, upload)).toBeNull();
});

test("browser handoff issues isolated upload proofs and rechecks original login, membership and instance", async () => {
  const workspaceId = crypto.randomUUID(),
    organizationId = crypto.randomUUID();
  const target = {
    instanceId: crypto.randomUUID(),
    memberId: crypto.randomUUID(),
    providerId: "native",
    expiresAt: new Date(Date.now() + 60_000),
  };
  let maySubmit = false;
  let activeUser: string | null = "author";
  let nativeCalls = 0;
  let changeDuringNativeCall = false;
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/__mothership/session")) return Response.json({ cookie: "dsh-auth-fixture=fixture" });
      if (path.endsWith("/mothershipPluginAuthor/invoke")) {
        nativeCalls++;
        if (changeDuringNativeCall) activeUser = "other";
      }
      return new Response();
    },
  });
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portProbe.port!;
  await portProbe.stop(true);
  const proofs: PluginUploadProof[] = [];
  const bench = createWorkbench({ platformOrigin: new URL("http://localhost"),
    domain: "localhost",
    port,
    secure: false,
    relaySecret: "fixture",
    cluster: { url: relay.url, key: "fixture" },
    identity: {
      actor: async (headers) =>
        headers.get("cookie") === "login=original" && activeUser
          ? { userId: activeUser, name: "Author", email: "author@example.test", platformAdmin: false }
          : null,
    },
    workspaces: {
      ownedTarget: async () => target,
      adminTarget: async () => {
        throw Error();
      },
    },
    plugins: {
      actorSession: async (headers) =>
        headers.get("cookie") === "login=original" && activeUser
          ? {
              anchor: { id: "fixture-session", tokenDigest: "fixture" },
              actor: { userId: activeUser, name: "Author", email: "author@example.test", platformAdmin: false },
            }
          : null,
      lockMemberSession: async () => null,
      lockTarget: async () => null,
      canExport: async () => true,
      canSubmit: async () => maySubmit,
      exports: async (request) => new URL(request.url).pathname.endsWith("/download")
        ? new Response("archive", { headers: { "Content-Type": "application/gzip" } }) : Response.json({ items: [] }),
      browser: async (_request, ctx) => {
        const uploadId = crypto.randomUUID();
        const proofId = ctx.issueProof(uploadId)!;
        proofs.push({ ...ctx.identity, uploadId, proofId });
        if (new URL(_request.url).pathname.endsWith("/late")) activeUser = null;
        return Response.json({ user: ctx.identity.userId });
      },
    },
  });
  const server = bench.start({ hostname: "127.0.0.1", port });
  const base = "http://127.0.0.1:" + port;
  try {
    const res = await bench.plugin.handle(
      new Request("http://localhost/api/organizations/" + organizationId + "/sandboxes/" + workspaceId + "/connect", {
        method: "POST",
        headers: { cookie: "login=original" },
      }),
    );
    const { url: handoff, input: handshake } = await prepareHandoff(base, await res.json());
    const headers = { origin: handoff.origin, host: handoff.host };
    const exchange = await fetch(base + "/_handoff", handshake);
    const cookie = exchange.headers.get("set-cookie")!.split(";")[0]!;
    const post = (extra: Record<string, string>) =>
      fetch(base + "/api/v1/workbench/plugins/upload-intents", {
        method: "POST",
        headers: { host: handoff.host, ...extra },
      });
    expect((await post({ cookie })).status).toBe(403);
    expect((await post({ ...headers, authorization: "Bearer runtime" })).status).toBe(401);
    const first = await post({ ...headers, cookie });
    expect(first.status).toBe(200);
    const binding = first.headers.get("x-mothership-plugin-binding");
    expect(binding).toBeTruthy();
    const remote = (tag: string | null, method = "mothershipPluginAuthor/invoke", action = "projects") =>
      fetch(base + "/api/" + method, {
        method: "POST",
        headers: { ...headers, cookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          method,
          rpcId: crypto.randomUUID(),
          payload: { args: { input: { binding: tag, requestId: crypto.randomUUID(), method: action } } },
        }),
      });
    expect((await remote(binding, undefined, "draft")).status).toBe(403);
    maySubmit = true;
    expect((await remote(binding, undefined, "draft")).status).toBe(200);
    const oversized = await fetch(base + "/api/mothershipPluginAuthor/invoke", {
      method: "POST",
      headers: { ...headers, cookie, "Content-Type": "application/json" },
      body: " ".repeat(16 * 1024 + 1),
    });
    expect(oversized.status).toBe(413);
    const exports = base + "/api/v1/workbench/app-exports";
    const download = exports + "/" + crypto.randomUUID() + "/download";
    const get = (url: string) => fetch(url, { headers: { ...headers, cookie } });
    expect((await get(exports)).headers.get("x-mothership-plugin-binding")).toBe(binding);
    expect((await fetch(exports, { method: "POST", headers: { ...headers, cookie } })).status).toBe(401);
    expect((await get(download)).status).toBe(401);
    expect((await get(download + "?binding=wrong")).status).toBe(401);
    const bytes = await get(download + "?binding=" + binding);
    expect(bytes.headers.get("x-request-id")).toBeTruthy();
    expect(await bytes.text()).toBe("archive");
    expect((await remote(null, "mothershipAppExport/invoke")).status).toBe(401);
    expect((await remote(binding, "mothershipAppExport/invoke")).status).toBe(200);
    expect((await remote(null)).status).toBe(401);
    expect((await remote(null, "mothershipPluginInstall/invoke")).status).toBe(401);
    expect((await remote(binding, "mothershipPluginInstall/invoke")).status).toBe(200);
    expect((await remote(binding)).status).toBe(200);
    expect(nativeCalls).toBe(2);
    const proof = proofs[0]!;
    expect(proof.proofId).not.toContain(cookie);
    expect(await bench.verifyPluginProof(proof)).toBe(true);
    expect(await bench.verifyPluginProof({ ...proof, workspaceId: crypto.randomUUID() })).toBe(false);
    activeUser = "other";
    expect((await remote(binding, "mothershipPluginInstall/invoke")).status).toBe(401);
    expect((await remote(binding)).status).toBe(401);
    expect(nativeCalls).toBe(2);
    expect((await post({ ...headers, cookie, "x-mothership-plugin-binding": binding! })).status).toBe(401);
    expect(proofs).toHaveLength(1);
    expect(await bench.verifyPluginProof(proof)).toBe(false);
    activeUser = null;
    expect(await bench.verifyPluginProof(proof)).toBe(false);
    activeUser = "author";
    const late = await fetch(base + "/api/v1/workbench/plugins/late", { headers: { ...headers, cookie } });
    expect(late.status).toBe(401);
    expect(await late.text()).not.toContain("author");
    activeUser = "author";
    changeDuringNativeCall = true;
    expect((await remote(binding)).status).toBe(401);
    expect(nativeCalls).toBe(3);
    activeUser = "author";
    const originalMember = target.memberId;
    target.memberId = crypto.randomUUID();
    expect(await bench.verifyPluginProof(proof)).toBe(false);
    target.memberId = originalMember;
    target.instanceId = crypto.randomUUID();
    expect(await bench.verifyPluginProof(proof)).toBe(false);
  } finally {
    await server.stop();
    await relay.stop(true);
  }
});

test.skipIf(!process.env.MOTHERSHIP_TEST_DATABASE_URL)(
  "a real signed-out Better Auth login invalidates the issued Host upload even while another login stays active",
  async () => {
    const url = process.env.MOTHERSHIP_TEST_DATABASE_URL!;
    const admin = openDatabase(url).client;
    try {
      await using catalog = await temporaryDatabase(url, admin);
      const accounts = await enterpriseFixture(catalog.db);
      const cookie = await accounts.signInMember();
      const otherLogin = await accounts.signInMember();
      const login = await accounts.identity.actorSession(new Headers({ cookie }));
      const member = login!.actor;
      const workspaceId = crypto.randomUUID();
      const { organizationId, memberId } = accounts.scope;
      const target = {
        instanceId: crypto.randomUUID(),
        memberId,
        providerId: "native",
        expiresAt: new Date(Date.now() + 60_000),
      };
      const relay = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
      const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
      const port = probe.port!;
      await probe.stop(true);
      let puts = 0;
      const store = createS3ObjectStore({
        endpoint: new URL("http://127.0.0.1:1"),
        bucket: "unused",
        region: "us-east-1",
        accessKey: "fixture",
        secretKey: "fixture",
        forcePathStyle: true,
      });
      const mod = createPluginsModule({
        db: catalog.db,
        objectStore: {
          ...store,
          async put() {
            puts++;
            throw Error("Unexpected write");
          },
        },
        identity: accounts.identity,
        compatibility: pluginCompatibility,
        verifyUploadProof: async (binding, connection): Promise<boolean> =>
          bench.verifyPluginProof(binding, connection),
        resolveRuntime: async () => null,
      });
      const bench = createWorkbench({ platformOrigin: new URL("http://localhost"),
        domain: "localhost",
        port,
        secure: false,
        relaySecret: "fixture",
        cluster: { url: relay.url, key: "fixture" },
        identity: accounts.identity,
        workspaces: {
          ownedTarget: async (actor, org, w) =>
            actor.userId === member?.userId &&
            org === organizationId &&
            w === workspaceId &&
            (await accounts.identity.directory.member({ organizationId, memberId }))?.userId === actor.userId
              ? target
              : null,
          adminTarget: async () => {
            throw Error("Unexpected admin action");
          },
        },
        plugins: {
          browser: mod.browser,
          actorSession: accounts.identity.actorSession,
          lockMemberSession: accounts.identity.lockWorkbenchMemberSession,
          lockTarget: async () => target,
        },
      });
      const server = bench.start({ hostname: "127.0.0.1", port });
      const base = "http://127.0.0.1:" + port;
      try {
        const connect = await accounts.request(
          bench.plugin,
          "/api/organizations/" + organizationId + "/sandboxes/" + workspaceId + "/connect",
          { cookie, method: "POST" },
        );
        const { url: handoff, input: handshake } = await prepareHandoff(base, await connect.json());
        const headers = { Origin: handoff.origin, Host: handoff.host };
        const exchange = await fetch(base + "/_handoff", handshake);
        const workbenchCookie = exchange.headers.getSetCookie()[0]!.split(";")[0]!;
        const request = (path: string, body?: unknown) =>
          fetch(base + "/api/v1/workbench/plugins/" + path, {
            method: body === undefined ? "GET" : "POST",
            headers: { ...headers, Cookie: workbenchCookie, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
        const input = {
          idempotencyKey: crypto.randomUUID(),
          name: "Real login",
          notes: "",
          size: 4,
          packageName: "test-login",
          packageVersion: "1.0.0",
          sha256: "0".repeat(64),
          userId: "forged",
        };
        const intent = await request("upload-intents", input);
        expect(intent.status).toBe(201);
        const { id, token } = (await intent.json()).data;
        const result = await request("upload-intents/" + id);
        expect(result.status).toBe(200);
        const receipt = (await result.json()).data;
        expect(receipt).toMatchObject({ id, status: "uploading", submissionId: null });
        expect(receipt).not.toHaveProperty("token");
        const binding = { userId: member.userId, organizationId, memberId };
        const checkLogin = (anchor = login!.anchor) =>
          catalog.db.transaction((tx) => accounts.identity.lockWorkbenchMemberSession(tx, anchor, binding));
        expect(await checkLogin()).toBeInstanceOf(Date);
        const identities = workbenchIdentityFixture(catalog.db);
        await identities.withReplacedSession(login!.anchor.id, async (tx) => {
          expect(await accounts.identity.lockWorkbenchMemberSession(tx, login!.anchor, binding)).toBeNull();
        });
        const busyInput = { ...input, idempotencyKey: crypto.randomUUID() };
        await identities.withOrganizationLock(organizationId, async () => {
          expect((await request("upload-intents", busyInput)).status).toBe(503);
        });
        expect((await request("upload-intents", busyInput)).status).toBe(201);
        expect(
          (await accounts.request(accounts.identity.plugin, "/api/auth/sign-out", { cookie, body: {} })).status,
        ).toBe(200);
        expect(await checkLogin()).toBeNull();
        expect(await accounts.identity.actor(new Headers({ cookie: otherLogin }))).not.toBeNull();
        expect((await request("upload-intents/" + id)).status).toBe(401);
        const put = await mod.plugin.handle(
          new Request("http://localhost/api/v1/runtime/plugins/uploads/" + id, {
            method: "PUT",
            headers: { authorization: "PluginUpload " + token },
            body: "test",
          }),
        );
        expect(put.status).toBe(403);
        expect(puts).toBe(0);
      } finally {
        await server.stop();
        await relay.stop(true);
        store.close();
      }
    } finally {
      await admin.end();
    }
  },
  20_000,
);
