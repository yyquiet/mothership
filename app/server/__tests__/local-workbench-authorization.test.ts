import { afterAll, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createDshResourcePreferences } from "@mothership/dsh-integration";
import { manifestAccess } from "../workbench/manifest-access";
import { workspaceManifest } from "./workspace-manifest";
import { createIdentityModule } from "@mothership/identity";
import { createWorkbenchesModule } from "@mothership/workbenches";
import { openDatabase } from "../db/database";
import { createApp } from "../app";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const db = url ? openDatabase(url) : undefined;
afterAll(() => db?.client.end());

test.skipIf(!url)("rebind rotates the origin and suspension immediately closes the device and rejects the old runtime epoch", async () => {
  await using isolated = await temporaryDatabase(url!, db!.client);
  let local: ReturnType<typeof createWorkbenchesModule> | undefined;
  const { request, cookie: admin, signInMember, scope } = await enterpriseFixture(isolated.db);
  const identity = createIdentityModule({ db: isolated.db, secret: "integration-fixture-local-secret", baseURL: "http://localhost",
    memberLifecycle: (tx, org, member, action) => local!.planStop(tx, org, member, action !== "stop"),
    organizationLifecycle: (tx, org) => local!.planStop(tx, org),
  });
  const preferences = createDshResourcePreferences({ db: isolated.db });
  const module = local = createWorkbenchesModule({
    onWorkspaceDeleted: (tx, target) => preferences.clear(tx, { ...target, workspaceSource: "local" }),
    db: isolated.db, identity, platformOrigin: "http://localhost" });
  const app = createApp(identity.plugin, module.plugin);
  const cookie = await signInMember();
  const organization = `/api/organizations/${scope.organizationId}`;
  const base = organization + "/workbenches";
  const path = "/api/v1/local-workbenches";
  const creation = await request(app, base + "/local", {
    cookie, headers: { "Idempotency-Key": crypto.randomUUID() }, body: { name: "设备一", targetOS: "linux" },
  });
  expect(creation.status).toBe(201);
  const first = (await creation.json()).data as { workbench: { id: string }; pairing: { id: string }; code: string };
  const id = first.workbench.id;
  const memberPath = base + "/" + id;
  const forbidden = await request(app, memberPath, { cookie: admin });
  expect([403, 404]).toContain(forbidden.status);
  expect((await request(app, base + "/local", {
    cookie, headers: { Origin: "https://other.example", "Idempotency-Key": crypto.randomUUID() },
    body: { name: "cross-site", targetOS: "macos" },
  })).status).toBe(403);
  const keys = generateKeyPairSync("ed25519");
  const der = keys.publicKey.export({ type: "spki", format: "der" });
  const fingerprint = createHash("sha256").update(der).digest("base64url");
  async function proof(purpose: "pair" | "recover" | "control" | "runtime", binding: { pairingId: string; redemptionId: string } | { bindingGeneration: number }) {
    const pairing = "pairingId" in binding;
    const chall = await request(app, path + "/challenges", { body: {
      purpose, workbenchId: id, ...(pairing ? { ...binding, publicKey: der.toString("base64url") } : binding),
    } });
    expect(chall.status).toBe(201);
    const { challengeId, nonce } = (await chall.json()).data as { challengeId: string; nonce: string };
    const message = ["mothership-local-workbench-v1", "http://localhost", purpose, id,
      pairing ? binding.pairingId : "-", pairing ? binding.redemptionId : "-", pairing ? "-" : binding.bindingGeneration,
      fingerprint, challengeId, nonce].join("\n");
    return { challengeId, signature: sign(null, Buffer.from(message), keys.privateKey).toString("base64url") };
  }
  async function redeem({ pairing, code }: { pairing: { id: string }; code: string }) {
    const redemptionId = crypto.randomUUID();
    const response = await request(app, path + "/pairings/redeem", { headers: { "Idempotency-Key": redemptionId },
      body: { ...await proof("pair", { pairingId: pairing.id, redemptionId }), code },
    });
    expect(response.status).toBe(200);
    return (await response.json()).data as { instanceId: string; bindingGeneration: number };
  }
  async function connect(generation: number, send = (_frame: string) => {}) {
    const response = await request(app, path + "/control-tickets", { body: await proof("control", { bindingGeneration: generation }) });
    expect(response.status).toBe(200);
    const { ticket } = (await response.json()).data as { ticket: string };
    const upgrade = new Request("http://localhost" + path + "/control", { headers: { Authorization: "Bearer " + ticket } });
    const binding = await module.authorizeControl(upgrade);
    expect(binding).not.toBeNull();
    expect(await module.authorizeControl(upgrade)).toBeNull();
    return module.connections.attach(binding!, { send, close() {} });
  }
  const current = await redeem(first);
  const target = { ...scope, workspaceSource: "local" as const, workspaceId: id };
  const resource = crypto.randomUUID();
  const manifest = workspaceManifest(manifestAccess("fixture", null, module.runtime), preferences, resource);
  const issue = async (bindingGeneration: number) => request(app, path + "/runtime-tokens", {
    body: await proof("runtime", { bindingGeneration }),
  });
  const firstToken = (await (await issue(current.bindingGeneration)).json()).data.accessToken;
  expect((await (await manifest(firstToken)).json()).data.mcp).toHaveLength(1);
  await preferences.set(target, resource, false, 0, async () => true);
  expect((await (await manifest(firstToken)).json()).data.mcp).toEqual([]);
  const device = await connect(current.bindingGeneration);
  expect(await module.connections.heartbeat(device, "ready")).toBe(true);
  const replacement = await request(app, memberPath + "/pairings", {
    cookie, headers: { "Idempotency-Key": crypto.randomUUID() },
    body: { purpose: "rebind", targetOS: "macos", expectedGeneration: current.bindingGeneration, confirmRebind: true },
  });
  expect(replacement.status).toBe(201);
  expect(device.signal.aborted).toBe(false);
  const next = await redeem((await replacement.json()).data as typeof first);
  expect(next.instanceId).not.toBe(current.instanceId);
  expect((await manifest(firstToken)).status).toBe(403);
  expect((await issue(current.bindingGeneration)).status).toBe(401);
  expect(device.signal.aborted).toBe(true);
  expect(await module.catalog.resolveOrigin(current.instanceId)).toBeNull();
  const frames: Array<{ operationId: string }> = [];
  const dispatch = Promise.withResolvers<Response>();
  const replacementDevice = await connect(next.bindingGeneration, frame => {
    const message = JSON.parse(frame) as { operationId: string };
    frames.push(message);
    void request(app, memberPath + "/operations/" + message.operationId, { cookie }).then(dispatch.resolve, dispatch.reject);
  });
  module.connections.detach(device);
  expect(module.connections.current(id)).toBe(replacementDevice);

  expect(await module.connections.heartbeat(replacementDevice, "failed")).toBe(true);
  const restart = (key: string) => request(app, memberPath + "/restart", { cookie, headers: { "Idempotency-Key": key },
    body: { expectedGeneration: next.bindingGeneration },
  });
  const key = crypto.randomUUID();
  const queued = await restart(key);
  expect(queued.status).toBe(202);
  const operation = (await queued.json()).data as { id: string; createdAt: string; expiresAt: string };
  expect(Date.parse(operation.expiresAt) - Date.parse(operation.createdAt)).toBe(180_000);
  expect((await (await dispatch.promise).json()).data).toMatchObject({ id: operation.id, status: "dispatched" });
  expect((await restart(crypto.randomUUID())).status).toBe(409);
  await module.acknowledgeRestart(device, { operationId: operation.id, result: "ready" });
  expect((await (await restart(key)).json()).data).toMatchObject({ id: operation.id, status: "dispatched" });
  await module.acknowledgeRestart(replacementDevice, { operationId: operation.id, result: "ready" });
  const terminal = await restart(key);
  expect(terminal.status).toBe(200);
  expect((await terminal.json()).data).toMatchObject({ id: operation.id, status: "succeeded" });
  expect(frames).toHaveLength(1);

  const issued = await issue(next.bindingGeneration);
  expect(issued.status).toBe(200);
  const { accessToken } = (await issued.json()).data as { accessToken: string };
  expect((await (await manifest(accessToken)).json()).data.mcp).toEqual([]);
  const runtimeRequest = new Request("http://localhost/api/v1/runtime/manifest", { headers: { Authorization: "Bearer " + accessToken } });
  const reference = module.runtime.reference(runtimeRequest);
  expect(reference).toBeString();
  expect(await module.runtime.scope(reference!)).toEqual(scope);
  const update = (active: boolean) => request(app, organization, { method: "PATCH", cookie: admin, body: { active } });
  expect((await update(false)).status).toBe(200);
  expect(replacementDevice.signal.aborted).toBe(true);
  expect((await issue(next.bindingGeneration)).status).toBe(403);
  expect(await module.runtime.scope(reference!)).toBeNull();
  expect((await update(true)).status).toBe(200);
  expect(await module.runtime.scope(reference!)).toBeNull();
  const resumed = await connect(next.bindingGeneration);
  expect(resumed.signal.aborted).toBe(false);
  expect((await manifest(accessToken)).status).toBe(403);
  expect((await preferences.list(target)).size).toBe(1);
  const deletion = () => request(app, memberPath, { method: "DELETE", cookie });
  const write = () => preferences.set(target, resource, true, 1, tx => module.catalog.lockLocalTarget(tx, resumed));
  const [concurrent, removed] = await Promise.all([write().catch(error => error.status), deletion()]);
  // Either ordering is valid. After deletion commits, the old binding cannot recreate a preference.
  if (typeof concurrent === "number") expect(concurrent).toBe(403);
  else expect(concurrent).toEqual({ enabled: true, revision: 2 });
  for (const result of [removed, await deletion()]) {
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ data: null, requestId: result.headers.get("X-Request-Id") });
  }
  expect(await module.catalog.resolveOrigin(next.instanceId)).toBeNull();
  expect((await issue(next.bindingGeneration)).status).toBe(401);
  await expect(write()).rejects.toMatchObject({ status: 403 });
  expect((await preferences.list(target)).size).toBe(0);
  module.close();
});
