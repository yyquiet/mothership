import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configureAutostart, promptAutostart } from "../instance/autostart.mjs";
import { acquireLock, writePrivate } from "../instance/storage.mjs";
import { instancePath } from "../instance/identity.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ms startup "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const platform = "http://localhost:5173";
  const workbench = randomUUID();
  const path = instancePath(root, platform, workbench);
  const keys = generateKeyPairSync("ed25519");
  const identity = { format: 1, platformOrigin: platform, workbenchId: workbench, bindingGeneration: 1, instanceId: randomUUID(),
    pairingId: randomUUID(), redemptionId: randomUUID(), releaseId: "first", projectDirectory: root,
    privateKey: keys.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url"),
    publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64url") };
  await writePrivate(join(path, "identity", "active.json"), identity);
  const item = {
    on: false, writes: [],
    async enabled() { return this.on; },
    async set(value) { this.writes.push(value); this.on = value; },
  };
  const options = { root, path, platform, workbench, program: join(root, "cli.mjs"), instanceId: identity.instanceId };
  return { item, options, run: (overrides = {}) => configureAutostart({ ...options, ...overrides }, () => item) };
}

test("write the localized prompt through the terminal stream before blocking on input", async () => {
  const prompts = [];
  const output = { write(value, done) {
    assert.equal(typeof value, "string");
    queueMicrotask(() => { prompts.push(value); done(); });
  } };
  const answers = ["?\r\n", "n\r\n"];
  const choice = await promptAutostart(output, buffer => {
    assert.equal(prompts.length, 3 - answers.length);
    return buffer.write(answers.shift());
  }, "zh");
  assert.equal(choice, false);
  assert.deepEqual(prompts, Array(2).fill("是否在登录电脑时启动此工作台？[Y/n] "));
  assert.equal(await promptAutostart(output, buffer => buffer.write("\r\n"), "en"), true);
  assert.match(prompts.at(-1), /Start this workspace/);
});

test("one command inverts system state once and respects external disable on resume", async t => {
  const { run, item } = await fixture(t);
  assert.equal(await run({ toggle: true }), "AUTOSTART_ON");
  assert.equal(await run({ toggle: true }), "AUTOSTART_OFF");
  item.on = true;
  assert.equal(await run({ toggle: true }), "AUTOSTART_OFF");
  await run({ ask: () => assert.fail("already answered") });
  assert.deepEqual(item.writes, [true, false, false]);
});

test("non-interactive/cancel skips, answers once, refreshes paths without re-enabling disabled jobs", async t => {
  const { run, item } = await fixture(t);
  await run({ ask: () => undefined });
  assert.equal(await run({ ask: () => true }), "AUTOSTART_ON");
  await run({ ask: () => assert.fail("already answered") });
  item.on = false;
  await run({ ask: () => assert.fail("already answered") });
  assert.deepEqual(item.writes, [true, true]);
});

test("declining suppresses future prompts and never registers a task", async t => {
  const { run, item } = await fixture(t);
  assert.equal(await run({ ask: () => false }), "AUTOSTART_OFF");
  await run({ ask: () => assert.fail("already declined") });
  assert.deepEqual(item.writes, []);
});

test("read failure does not mutate, uncertain write is never replayed, denied answer is remembered", async t => {
  const { run, item } = await fixture(t);
  const read = item.enabled;
  item.enabled = async () => { throw new Error("PRIVATE_SENTINEL"); };
  await assert.rejects(run({ toggle: true }), { key: "AUTOSTART_READ" });
  assert.deepEqual(item.writes, []);
  item.enabled = read;
  item.set = async value => { item.writes.push(value); throw new Error("PRIVATE_SENTINEL"); };
  await assert.rejects(run({ ask: () => true }), { key: "AUTOSTART_FAILED" });
  await run({ ask: () => assert.fail("already answered") });
  item.set = async value => { item.writes.push(value); item.enabled = async () => { throw new Error("PRIVATE_SENTINEL"); }; };
  await assert.rejects(run({ toggle: true }), { key: "AUTOSTART_UNKNOWN" });
  assert.deepEqual(item.writes, [true, true]);
});

test("rejects concurrent toggles and stale bindings", async t => {
  const { run, item } = await fixture(t);
  await assert.rejects(run({ instanceId: randomUUID(), toggle: true }), { key: "BINDING" });
  const original = item.set;
  item.set = async value => {
    await assert.rejects(run({ toggle: true }), { key: "AUTOSTART_BUSY" });
    await original.call(item, value);
  };
  await run({ toggle: true });
  assert.deepEqual(item.writes, [true]);
});

test("an answer survives a simultaneous binding operation, without touching the system item", async t => {
  const { run, item, options } = await fixture(t);
  const release = await acquireLock(join(options.path, "identity", "pair.lock"));
  try {
    await assert.rejects(run({ ask: () => true }), { key: "PAIR_BUSY" });
  } finally { await release(); }
  await run({ ask: () => assert.fail("a setup failure should not repeat the question") });
  assert.deepEqual(item.writes, []);
});

test("a stale prompt cannot alter a replacement binding", async t => {
  const { run, item } = await fixture(t);
  await assert.rejects(run({ ask: () => true, instanceId: randomUUID() }), { key: "BINDING" });
  assert.equal(await run({ ask: () => false }), "AUTOSTART_OFF");
  assert.deepEqual(item.writes, []);
});
