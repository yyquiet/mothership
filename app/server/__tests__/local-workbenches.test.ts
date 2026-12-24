import { afterAll, expect, test } from "bun:test";
import { createDshResourcePreferences } from "@mothership/dsh-integration";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { createApp } from "../app";
import * as workbenches from "@mothership/workbenches";
import { generateKeyPairSync, createHash, sign } from "node:crypto";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const db = url ? openDatabase(url) : undefined;
afterAll(() => db?.client.end());

test.skipIf(!url)("member can enroll two native workbenches and a repeated request issues no second code", async () => {
  await using catalog = await temporaryDatabase(url!, db!.client);
  const { identity, request, signInMember, scope, cookie: adminCookie } = await enterpriseFixture(catalog.db, workbenches.planLocalMemberWorkbenches);
  const module = workbenches.createWorkbenchesModule({ db: catalog.db, identity, platformOrigin: "http://localhost",
    launcherRelease: { version: "1.0.0", autostart: false, systems: ["windows"] } });
  const app = createApp(identity.plugin, module.plugin);
  const cookie = await signInMember();
  const base = `/api/organizations/${scope.organizationId}/workbenches`;
  const enroll = (key: string, name: string) => request(app, base + "/local", {
    cookie, headers: { "Idempotency-Key": key }, body: { name, targetOS: "windows" },
  });
  const key = crypto.randomUUID();
  const [a, b] = await Promise.all([enroll(key, "办公室电脑"), enroll(key, "办公室电脑")]);
  const created = a.status === 201 ? a : b;
  const repeated = a.status === 201 ? b : a;
  expect(created.status).toBe(201);
  expect(repeated.status).toBe(200);
  const first = (await created.json()).data as { workbench: { id: string }; pairing: { id: string }; code: string };
  expect(first.workbench).not.toHaveProperty("canDownloadManager");
  expect((await repeated.json()).data).toMatchObject({ workbench: { id: first.workbench.id }, code: null });
  expect((await enroll(key, "不同设备")).status).toBe(409);
  expect((await enroll(crypto.randomUUID(), "第二台电脑")).status).toBe(201);

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ type: "spki", format: "der" });
  const fp = createHash("sha256").update(der).digest("base64url");
  const redemptionId = crypto.randomUUID();
  const device = "/api/v1/local-workbenches";
  async function proof(purpose: "pair" | "recover") {
    const r = await request(app, device + "/challenges", { body: {
      purpose, redemptionId, workbenchId: first.workbench.id, pairingId: first.pairing.id, publicKey: der.toString("base64url"),
    } });
    expect(r.status).toBe(201);
    const { challengeId, nonce } = (await r.json()).data as { challengeId: string; nonce: string };
    const bytes = ["mothership-local-workbench-v1", "http://localhost", purpose, first.workbench.id, first.pairing.id,
      redemptionId, "-", fp, challengeId, nonce].join("\n");
    return { challengeId, signature: sign(null, Buffer.from(bytes), privateKey).toString("base64url") };
  }
  const redeemed = await request(app, device + "/pairings/redeem", {
    headers: { "Idempotency-Key": redemptionId }, body: { ...await proof("pair"), code: first.code },
  });
  const binding = (await redeemed.json()).data;
  expect(redeemed.status).toBe(200);
  expect(binding).toMatchObject({ workbenchId: first.workbench.id, bindingGeneration: 1 });
  const recovered = await request(app, device + "/pairings/recover", { body: await proof("recover") });
  expect(recovered.status).toBe(200);
  expect((await recovered.json()).data).toEqual(binding);
  const update = base + "/" + first.workbench.id + "/dsh-update";
  expect((await request(app, update)).status).toBe(401);
  expect((await request(app, update, { cookie: adminCookie })).status).toBe(403);
  expect((await request(app, update, { cookie, body: {}, headers: { Origin: "http://invalid.test" } })).status).toBe(403);
  expect((await request(app, update, { cookie, headers: { "X-Mothership-Account": "switched" } })).status).toBe(409);
  expect((await request(app, update, { cookie, headers: { Origin: "http://invalid.test" } })).status).toBe(403);
  const unavailable = await request(app, update, { cookie });
  expect(unavailable.status).toBe(200);
  expect(await unavailable.json()).toMatchObject({ data: null, requestId: unavailable.headers.get("x-request-id") });
  expect((await request(app, update, { cookie, body: {} })).status).toBe(404);
  const session = (await identity.actorSession(new Headers({ cookie })))!;
  const target = (await module.catalog.resolveLocal(session.actor, scope.organizationId, first.workbench.id))!;
  let sent = 0;
  const send = () => { sent++; };
  const authorize = module.catalog.authorizeRuntime;
  expect(await authorize(target, { ...session.anchor, tokenDigest: "stale" }, send)).toBe(false);
  for (const key of ["workspaceId", "originId", "credentialEpoch", "userId", "memberId", "organizationId", "membershipGeneration"] as const)
    expect(await authorize({ ...target, [key]: crypto.randomUUID() }, session.anchor, send)).toBe(false);
  expect(await authorize({ ...target, bindingGeneration: 2 }, session.anchor, send)).toBe(false);
  expect(sent).toBe(0);
  expect(await authorize(target, session.anchor, send)).toBe(true);
  expect(sent).toBe(1);

  const enabled = workbenches.createWorkbenchesModule({ db: catalog.db, identity, platformOrigin: "http://localhost",
    launcherRelease: { version: "1.10.0", autostart: true, systems: ["windows"], management: true },
    runtimeRelease: { format: 1, bootstrapApi: 1, dshVersion: "1.0", bytes: 3, sha256: "a".repeat(64), keyId: "b".repeat(64),
      baseSha256: "c".repeat(64), sequence: 1, signature: "A".repeat(86), url: "/downloads/local-workbench/releases/1/runtime.json.gz" },
    updateLocal: async () => Response.json(null) });
  const deviceConnection = enabled.connections.attach(target, { send, close() {} });
  const actions = async () => (await enabled.catalog.list(session.actor, scope.organizationId)).items[0]!.allowedActions;
  const view = async () => (await enabled.catalog.list(session.actor, scope.organizationId)).items;
  const [bound, pending] = await view();
  expect(bound).toHaveProperty("canToggleAutostart", true);
  expect(pending).not.toHaveProperty("canToggleAutostart");
  expect(bound).toHaveProperty("canDownloadManager", true);
  expect(pending).toHaveProperty("canDownloadManager", true);
  for (const version of ["1.9.0", "1.9.99", "1.10.0-rc.1"]) {
    await enabled.connections.heartbeat(deviceConnection, "ready", 1, false, undefined, version);
    expect((await view())[0]).toHaveProperty("launcherUpdateAvailable", true);
  }
  for (const version of ["1.10.0", "1.10.0+other", "2.0.0", "", "not-a-version", "1.2", undefined]) {
    await enabled.connections.heartbeat(deviceConnection, "ready", 1, true, undefined, version);
    expect((await view())[0]).not.toHaveProperty("launcherUpdateAvailable");
  }
  expect(await enabled.connections.heartbeat(deviceConnection, "ready")).toBe(true);
  expect(await actions()).not.toContain("update");
  expect(await enabled.connections.heartbeat(deviceConnection, "ready", 1, false)).toBe(true);
  expect(await actions()).not.toContain("update");
  expect(await actions()).not.toContain("openLocal");
  expect(await enabled.connections.heartbeat(deviceConnection, "ready", 1, true, { port: 41234 })).toBe(true);
  expect(await actions()).toContain("openLocal");
  expect(await enabled.connections.heartbeat(deviceConnection, "failed", 1, true)).toBe(true);
  expect(await actions()).not.toContain("openLocal");
  expect(await actions()).toContain("update");

  // Rebinding targets the new OS, while management of the current device still targets Windows.
  const managed = createApp(identity.plugin, enabled.plugin);
  const rebind = await request(managed, base + "/" + first.workbench.id + "/pairings", {
    cookie, headers: { "Idempotency-Key": crypto.randomUUID() },
    body: { purpose: "rebind", expectedGeneration: 1, confirmRebind: true, targetOS: "macos" },
  });
  expect(rebind.status).toBe(201);
  expect((await rebind.json()).data.workbench).not.toHaveProperty("canDownloadManager");
  expect((await view())[0]).toHaveProperty("canDownloadManager", true);

  await enabled.connections.heartbeat(deviceConnection, "ready", 1, true, undefined, "1.0.0");
  enabled.close();
  expect((await view())[0]).not.toHaveProperty("launcherUpdateAvailable");
  expect((await view())[0]).toHaveProperty("canToggleAutostart", true);
  expect(await actions()).not.toContain("update");
  const listed = await request(app, base, { cookie });
  const legacy = (await listed.json()).data;
  expect(legacy[0]).not.toHaveProperty("canToggleAutostart");
  expect(legacy[0]).not.toHaveProperty("canDownloadManager");
  expect(legacy).toMatchObject([{ source: "local", connectionState: "offline" }, { source: "local", connectionState: "pending" }]);
});

test.skipIf(!url)("manager availability follows the requested OS on first issue, reissue and idempotent replay", async () => {
  await using catalog = await temporaryDatabase(url!, db!.client);
  const { identity, request, signInMember, scope } = await enterpriseFixture(catalog.db);
  const module = workbenches.createWorkbenchesModule({ db: catalog.db, identity, platformOrigin: "http://localhost",
    launcherRelease: { version: "1.10.0", autostart: true, systems: ["macos", "linux"], management: true } });
  const app = createApp(identity.plugin, module.plugin);
  const cookie = await signInMember();
  const base = `/api/organizations/${scope.organizationId}/workbenches`;
  async function issue(path: string, body: object, key = crypto.randomUUID(), status = 201) {
    const result = await request(app, base + path, { cookie, headers: { "Idempotency-Key": key }, body });
    expect(result.status).toBe(status);
    return (await result.json()).data;
  }
  const key = crypto.randomUUID();
  const initial = { name: "laptop", targetOS: "macos" };
  const { workbench } = await issue("/local", initial, key);
  expect(workbench.canDownloadManager).toBe(true);
  expect(workbench).not.toHaveProperty("canToggleAutostart");
  expect(await issue("/local", initial, key, 200)).toMatchObject({ workbench: { canDownloadManager: true }, code: null });
  const path = "/" + workbench.id + "/pairings";
  const windows = { purpose: "initial", expectedGeneration: 0, targetOS: "windows" };
  const reissueKey = crypto.randomUUID();
  expect((await issue(path, windows, reissueKey)).workbench).not.toHaveProperty("canDownloadManager");
  expect((await issue(path, windows, reissueKey, 200)).workbench).not.toHaveProperty("canDownloadManager");
  expect((await issue(path, { ...windows, targetOS: "linux" })).workbench.canDownloadManager).toBe(true);
  module.close();
});

test.skipIf(!url)("permanent batch revocation cleans only local preferences and rolls back as a unit without a launcher", async () => {
  await using catalog = await temporaryDatabase(url!, db!.client);
  const { identity, request, signInMember, scope } = await enterpriseFixture(catalog.db);
  const module = workbenches.createWorkbenchesModule({ db: catalog.db, identity, platformOrigin: "http://localhost" });
  const preferences = createDshResourcePreferences({ db: catalog.db });
  const cookie = await signInMember();
  const resourceId = crypto.randomUUID();
  const enroll = async (name: string) => {
    const result = await request(createApp(module.plugin), `/api/organizations/${scope.organizationId}/workbenches/local`, {
      cookie, headers: { "Idempotency-Key": crypto.randomUUID() }, body: { name, targetOS: "linux" },
    });
    expect(result.status).toBe(201);
    return { ...scope, workspaceSource: "local" as const, workspaceId: (await result.json()).data.workbench.id as string };
  };
  const first = await enroll("第一台"), second = await enroll("第二台");
  const cloud = { ...first, workspaceSource: "cloud" as const };
  for (const target of [first, second, cloud]) await preferences.set(target, resourceId, false, 0, async () => true);
  module.close();

  const remove = (fail: boolean) => catalog.db.transaction(tx =>
    workbenches.planLocalStop(tx, scope.organizationId, scope.memberId, true, async (connection, target) => {
      await preferences.clear(connection, { ...target, workspaceSource: "local" });
      if (fail) throw new Error("interrupted");
    }));
  await expect(remove(true)).rejects.toThrow("interrupted");
  for (const target of [first, second]) expect((await preferences.list(target)).size).toBe(1);
  expect(await remove(false)).toHaveLength(2);
  expect(await remove(false)).toHaveLength(0);
  for (const target of [first, second]) expect((await preferences.list(target)).size).toBe(0);
  expect((await preferences.list(cloud)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
});
