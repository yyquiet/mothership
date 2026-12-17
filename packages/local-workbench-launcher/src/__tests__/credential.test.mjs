import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { readRecord } from "../instance/storage.mjs";
import { createCredentialRenewal } from "../supervisor/credential.mjs";
import { PlatformError } from "../transport/platform.mjs";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "launcher-renewal-"));
  const path = join(root, "runtime.json");
  const keys = generateKeyPairSync("ed25519");
  const identity = { platformOrigin: "https://platform.example", workbenchId: randomUUID(), bindingGeneration: 1,
    instanceId: randomUUID(), publicKey: keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    privateKey: keys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url") };
  const controller = new AbortController();
  const events = new EventEmitter();
  const requests = [];
  const expires = ms => new Date(Date.now() + ms).toISOString();
  const secret = () => randomBytes(32).toString("base64url");
  const grant = (lifetime = 300_000) => ({ tokenType: "Bearer", accessToken: "lwr1." + secret(),
    expiresAt: expires(lifetime), instanceId: identity.instanceId });
  const call = async (route, body) => {
    if (route === "/challenges") {
      assert.deepEqual(body, { purpose: "runtime", workbenchId: identity.workbenchId, bindingGeneration: 1 });
      return { challengeId: randomUUID(), nonce: secret(), expiresAt: expires(60_000) };
    }
    assert.equal(route, "/runtime-tokens");
    const request = Promise.withResolvers();
    requests.push(body.challengeId);
    events.emit("request", request);
    return request.promise;
  };
  const renewal = createCredentialRenewal({ identity, call, path, signal: controller.signal,
    failed: error => events.emit("failed", error),
    revoked: error => { events.emit("revoked", error); controller.abort(); }, issued: () => events.emit("issued") });
  const next = event => once(events, event, { signal: AbortSignal.timeout(3000) }).then(([value]) => value);
  return {
    requests, next, grant, connect: renewal.connected, read: () => readRecord(path),
    async issue(request, lifetime) {
      const value = grant(lifetime);
      const published = next("issued");
      request.resolve(value);
      await published;
      assert.deepEqual(await readRecord(path), value);
    },
    async close() {
      controller.abort();
      await renewal.done;
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("reconnect replaces an unexpired token and coalesces with startup and scheduled renewal", async () => {
  const f = await fixture();
  try {
    const startup = f.next("request");
    f.connect();
    f.connect();
    await f.issue(await startup);
    const old = await f.read();
    // A restarted platform has lost its grant map even though this file has four minutes until renewal.
    const refresh = f.next("request");
    f.connect();
    f.connect();
    await f.issue(await refresh, 60_000);
    assert.notEqual((await f.read()).accessToken, old.accessToken);
    await f.issue(await f.next("request"));
    assert.equal(f.requests.length, 3);
    assert.equal(new Set(f.requests).size, 3);
  } finally { await f.close(); }
});

test("a late response from a previous control process cannot satisfy the latest reconnect", async () => {
  const f = await fixture();
  try {
    const startup = f.next("request");
    f.connect();
    await f.issue(await startup, 60_000);
    const original = await f.read();
    const pending = await f.next("request");
    const replacement = f.next("request");
    f.connect();
    f.connect();
    assert.equal(f.requests.length, 2);
    pending.resolve(f.grant());
    const current = await replacement;
    assert.deepEqual(await f.read(), original);
    await f.issue(current);
    assert.equal(f.requests.length, 3);
  } finally { await f.close(); }
});

test("reconnects cannot bypass retry backoff, and a device denial stops renewal", async () => {
  const f = await fixture();
  try {
    const startup = f.next("request");
    f.connect();
    const first = await startup;
    const retry = f.next("request");
    const started = performance.now();
    const reported = f.next("failed");
    first.reject(new PlatformError(503, "BUSY"));
    assert.equal((await reported).code, "BUSY");
    await sleep(50);
    f.connect();
    f.connect();
    const retried = await retry;
    assert.ok(performance.now() - started >= 950);
    const revoked = f.next("revoked");
    retried.reject(new PlatformError(403, "ACCESS_REVOKED"));
    assert.equal((await revoked).code, "ACCESS_REVOKED");
    f.connect();
    assert.equal(await f.read(), null);
    assert.equal(f.requests.length, 2);
  } finally { await f.close(); }
});

test("a generation conflict on reconnect revokes the device without publishing a new grant", async () => {
  const f = await fixture();
  try {
    const startup = f.next("request");
    f.connect();
    await f.issue(await startup);
    const refresh = f.next("request");
    f.connect();
    const revoked = f.next("revoked");
    (await refresh).reject(new PlatformError(409, "GENERATION_CHANGED"));
    assert.equal((await revoked).code, "GENERATION_CHANGED");
    assert.equal(f.requests.length, 2);
  } finally { await f.close(); }
});
