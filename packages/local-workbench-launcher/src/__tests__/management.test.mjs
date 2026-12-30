import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { instancePath, pair } from "../instance/identity.mjs";
import { acquireLock, readRecord, writePrivate } from "../instance/storage.mjs";
import { localCommand, startLocalControl } from "../supervisor/local-control.mjs";

const node = execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
const base = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(base, "src", "cli.mjs");
const menu = join(base, "src", "install", "management-menu.mjs");

async function fixture(t, platform = "http://127.0.0.1:1") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "工作台 & $ ")));
  const input = { platform, workbench: randomUUID(), name: "测试 & $", os: "linux", code: randomBytes(32).toString("base64url"),
    pairing: randomUUID(), expectedGeneration: 0, expiresAt: "2020-01-01T00:00:00Z" };
  const path = instancePath(root, platform, input.workbench);
  const control = join(path, "run", "control.json");
  t.after(async () => {
    await localCommand(control, "stop");
    for (let n = 0; n < 80 && await readRecord(join(path, "run", "supervisor.lock")); n++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await rm(root, { recursive: true, force: true });
  });
  const instanceId = randomUUID();
  const options = { root, ...input, projectDirectory: root, releaseId: "old" };
  const request = async url => Response.json({ requestId: randomUUID(), data: url.endsWith("/challenges") ?
    { challengeId: randomUUID(), nonce: randomBytes(32).toString("base64url"), expiresAt: "2099-01-01T00:00:00Z" } :
    { workbenchId: input.workbench, instanceId, bindingGeneration: 1 } });
  function run(args, stdin, extras = {}, beforeInput) {
    const env = { ...process.env, HOME: root, USERPROFILE: root, LC_ALL: "en", MOTHERSHIP_LOCAL_WORKBENCH_ROOT: root, ...extras };
    return new Promise((resolve, reject) => {
      const child = execFile(node, args, { env, timeout: 15000 }, (error, stdout, stderr) => {
        if (error && error.code !== 1) return reject(error);
        assert.ok(![stdout, stderr, ...child.spawnargs].some(value => value.includes(input.code)));
        resolve({ stdout, stderr, exit: error?.code ?? 0 });
      });
      if (!beforeInput) child.stdin.end(stdin);
      else {
        const ready = chunk => {
          if (!chunk.includes("Choose an action")) return;
          child.stdout.off("data", ready);
          beforeInput().then(() => child.stdin.end(stdin), reject);
        };
        child.stdout.on("data", ready);
      }
    });
  }
  async function manage(operation, more = {}) {
    const result = await run([cli, "manage", "--platform", platform, "--workbench", input.workbench],
      JSON.stringify({ operation, offline: true, ...more }));
    assert.ok(result.stdout, result.stderr);
    return JSON.parse(result.stdout);
  }
  async function install(releaseId = "local", native = "native") {
    const dir = join(root, "releases", releaseId);
    await mkdir(dir, { recursive: true });
    await cp(join(base, "src"), join(dir, "src"), { recursive: true, filter: name => !name.endsWith("__tests__") });
    await cp(join(base, "package.json"), join(dir, "package.json"));
    await writeFile(join(dir, ".installed"), "");
    const bin = join(dir, "node_modules", "@deepseek-ai", "dsh", "lib");
    await mkdir(bin, { recursive: true });
    await cp(join(base, "src/__tests__", native + "-fixture.mjs"), join(bin, "bin.js"));
    const pkg = await readRecord(join(dir, "package.json"));
    await writeFile(join(bin, "../package.json"), JSON.stringify({
      type: "module", name: "@deepseek-ai/dsh", version: pkg.dependencies["@deepseek-ai/dsh"], bin: { dsh: "lib/bin.js" },
    }));
    await cp(join(base, "node_modules", "ws"), join(dir, "node_modules", "ws"), { recursive: true, dereference: true });
    return { releaseId, executable: node, program: join(dir, "src", "cli.mjs") };
  }
  const open = async (lines, target, online = false, lang = "en", beforeInput) => {
    const script = 'import { runMenu } from ' + JSON.stringify(menu) + ';' +
      'const data = JSON.parse(process.env.FIXTURE); delete process.env.FIXTURE; await runMenu({...data,prepare:async()=>{console.log("PREPARE");' +
      'if(!data.target)throw Error("PRIVATE");return data.target}});';
    const result = await run(["--input-type=module", "--eval", script], lines.join("\n") + "\n",
      { LC_ALL: lang, FIXTURE: JSON.stringify({ input, target, root, online }) }, beforeInput);
    assert.equal(result.exit, 0, result.stderr);
    return result.stdout + result.stderr;
  };
  return { root, path, input, instanceId, control, bind: () => pair(options, request), manage, install, open };
}

test("management starts a single detached offline supervisor, reports actual status and waits for stop", async t => {
  const { bind, path, manage, control } = await fixture(t);
  await bind();
  assert.equal((await manage("inspect")).running, false);
  assert.equal((await manage("start")).ok, true);
  const first = await readRecord(control);
  assert.ok(first);
  assert.equal((await localCommand(control, "status")).connected, false);
  assert.equal((await manage("start")).ok, true);
  assert.deepEqual(await readRecord(control), first);
  assert.equal((await manage("restart")).ok, true);
  assert.notDeepEqual(await readRecord(control), first);
  assert.equal((await manage("stop")).ok, true);
  assert.equal(await readRecord(join(path, "run", "supervisor.lock")), null);
  assert.equal(await readRecord(join(path, "launcher.json")), null);
});

test("management rejects concurrent writes and never starts over an unresponsive supervisor", async t => {
  const { bind, manage, path, control } = await fixture(t);
  await bind();
  const release = await acquireLock(join(path, "run", "management.lock"));
  try { assert.match((await manage("toggle")).message, /in progress/); }
  finally { await release(); }
  const unlock = await acquireLock(join(path, "run", "supervisor.lock"));
  try {
    assert.equal((await manage("restart")).ok, false);
    assert.equal(await readRecord(control), null);
  } finally { await unlock(); }
});

test("offline menu recovers a lock whose writer exited between publication and temporary file cleanup", async t => {
  const { bind, open, install, path, instanceId } = await fixture(t);
  await bind();
  await writePrivate(join(path, "launcher.json"), { ...await install(), format: 1, instanceId });
  const lock = join(path, "run", "management.lock");
  await writePrivate(lock + ".tmp", { owner: randomUUID(), pid: process.pid, bootEpoch: Date.now() - 5000, started: "expired" });
  await link(lock + ".tmp", lock);
  assert.match(await open(["2", "y", "0"]), /Choose an action/);
  assert.equal(await readRecord(lock), null);
});

test("offline menu uses the selected installation, ignores expired codes and cancels stop by default", async t => {
  const { bind, open, install, path, instanceId, control } = await fixture(t);
  await bind();
  const target = await install();
  await writePrivate(join(path, "launcher.json"), { ...target, format: 1, instanceId });
  const output = await open(["", "invalid", "1", "2", "", "5", "0"]);
  assert.match(output, /Restart .*local/i);
  assert.match(output, /waiting .*platform/i);
  assert.match(output, /DSH/);
  assert.doesNotMatch(output, /PREPARE|expired|Project directory/);
  assert.ok(await localCommand(control, "status"));
  assert.match(await open(["2", "y", "0"], null, false, "zh"), /已停止/);
  assert.equal(await localCommand(control, "status"), null);
});

test("failed preparation, unsafe launcher paths and stale files do not replace a running binding", async t => {
  const { bind, open, install, path, input, instanceId, control } = await fixture(t);
  const active = await bind();
  const target = await install();
  const file = join(path, "launcher.json");
  await writePrivate(file, { ...target, format: 1, instanceId, program: cli });
  assert.match(await open(["0"]), /online|connect/i);
  await writePrivate(file, { ...target, format: 1, instanceId });
  let stops = 0;
  const close = await startLocalControl({ path: control, status: () => ({ connected: true, dshState: "ready",
    bindingGeneration: 1, instanceId }), stop() { stops++; } });
  try {
    input.pairing = randomUUID();
    input.expiresAt = "2099-01-01T00:00:00Z";
    const output = await open(["3", "n", "0"], null, true);
    assert.match(output, /PREPARE/);
    assert.match(output, /local/i);
    assert.doesNotMatch(output, /PRIVATE|Project directory/);
    assert.equal(stops, 0);
    assert.deepEqual(await readRecord(join(path, "identity", "active.json")), active);
  } finally { await close(); }
});

test("first use requires a valid code and an explicitly confirmed absolute project folder", async t => {
  const { open, path, input, install, root } = await fixture(t);
  const target = await install();
  assert.match(await open([""], target, true), /expired/i);
  input.expiresAt = "2099-01-01T00:00:00Z";
  assert.match(await open(["relative", root, "", ""], target, true), /Project directory/);
  assert.equal(await readRecord(join(path, "identity", "pending.json")), null);
  await assert.rejects(readFile(join(path, "identity", "active.json")), { code: "ENOENT" });
});

test("only a ready instance publishes its own launcher record and keeps one prior usable release", async t => {
  const { bind, path, install, root } = await fixture(t);
  const identity = await bind();
  const { rememberLauncher } = await import("../instance/management.mjs");
  const first = await install("first");
  const second = await install("second");
  const file = join(path, "launcher.json");
  await rememberLauncher({ root, path, program: first.program }, identity);
  const initial = await readRecord(file);
  assert.deepEqual(initial, { ...first, executable: process.execPath, format: 1, instanceId: identity.instanceId });
  await rememberLauncher({ root, path, program: second.program }, identity);
  await rememberLauncher({ root, path, program: second.program }, identity);
  assert.deepEqual(await readRecord(file), { ...second, executable: process.execPath, format: 1, instanceId: identity.instanceId, previous: initial });
  await rememberLauncher({ root, path, program: cli }, identity);
  assert.equal((await readRecord(file)).releaseId, "second");
});

test("managed pairing rejects stale replacement and reuses an unredeemed pending key", async t => {
  const { bind, path, input, manage, root } = await fixture(t);
  const active = await bind();
  const replacement = { offline: false, expectedGeneration: 0, pairing: randomUUID(), code: input.code,
    expiresAt: "2099-01-01T00:00:00Z", project: root };
  assert.equal((await manage("pair", replacement)).ok, false);
  const file = join(path, "identity", "pending.json");
  assert.equal(await readRecord(file), null);
  replacement.expectedGeneration = 1;
  assert.equal((await manage("pair", replacement)).ok, false);
  const record = await readRecord(file);
  assert.equal(record.pairingId, replacement.pairing);
  assert.ok(!JSON.stringify(record).includes(input.code));
  assert.equal((await manage("pair", replacement)).ok, false);
  assert.deepEqual(await readRecord(file), record);
  assert.deepEqual(await readRecord(join(path, "identity", "active.json")), active);
});

async function platformServer(t) {
  const state = { urls: [], redeemed: false, loseResponse: false, redeems: 0, connections: 0 };
  const server = createServer(async (req, res) => {
    state.urls.push(req.url);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const requestId = randomUUID();
    const secret = () => randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 120000).toISOString();
    const binding = { instanceId: state.instanceId, bindingGeneration: state.generation ?? 1, workbenchId: state.workbench };
    const ok = data => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data, requestId }));
    if (req.url.endsWith("/challenges")) return ok({ challengeId: randomUUID(), nonce: secret(), expiresAt });
    if (req.url.endsWith("/redeem")) {
      state.redeems++;
      state.redeemed = true;
      if (state.loseResponse) return res.destroy();
      return ok(binding);
    }
    if (req.url.endsWith("/recover")) {
      assert.equal(body.code, undefined);
      if (state.recoveryDown) return res.destroy();
      if (state.stalePending) return res.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({
        requestId, error: { code: "GENERATION_CHANGED", message: "PRIVATE" },
      }));
      if (state.redeemed) return ok(binding);
      return res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({
        requestId, error: { code: "REDEMPTION_NOT_FOUND", message: "PRIVATE" },
      }));
    }
    if (req.url.endsWith("/control-tickets") && state.invalidProof)
      return res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({
        requestId, error: { code: "INVALID_PROOF", message: "PRIVATE" },
      }));
    if (req.url.endsWith("/control-tickets") && state.revoke)
      return res.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({
        requestId, error: { code: "GENERATION_CHANGED", message: "PRIVATE" },
      }));
    if (req.url.endsWith("/control-tickets")) return ok({ ticket: secret(), expiresAt });
    if (req.url.endsWith("/runtime-tokens"))
      return ok({ tokenType: "Bearer", accessToken: "lwr1." + secret(), expiresAt, instanceId: state.instanceId });
    res.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", socket => {
    state.connections++;
    socket.send(JSON.stringify({ v: 1, type: "welcome", connectionId: randomUUID(), workbenchId: state.workbench,
      bindingGeneration: state.generation ?? 1, heartbeatSeconds: 5 }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    sockets.clients.forEach(socket => socket.terminate());
    sockets.close();
    server.close();
  });
  const data = await fixture(t, "http://127.0.0.1:" + server.address().port);
  state.workbench = data.input.workbench;
  state.instanceId = data.instanceId;
  data.input.expiresAt = "2099-01-01T00:00:00Z";
  return { ...data, state };
}

test("a lost redemption response recovers after expiry without redeeming a second time", async t => {
  const { root, open, path, input, state, install } = await platformServer(t);
  const target = await install();
  state.loseResponse = true;
  await open([root, "y", ""], target, true);
  assert.equal(state.redeems, 1);
  assert.ok(await readRecord(join(path, "identity", "pending.json")));
  input.expiresAt = "2020-01-01T00:00:00Z";
  const result = await open(["0"], target, true);
  assert.match(result, /1\. Start/);
  assert.doesNotMatch(result, /expired|Project directory/i);
  assert.ok(await readRecord(join(path, "identity", "active.json")));
  assert.equal(await readRecord(join(path, "identity", "pending.json")), null);
  assert.equal(state.redeems, 1);
  assert.ok(state.urls.every(url => !url.includes(input.code)));
});

test("first pairing starts a real supervisor and failed upgrade rolls back only after the candidate exits", async t => {
  const { root, open, state, path, control, install } = await platformServer(t);
  const target = await install();
  const result = await open([root, "y", "n", ""], target, true);
  assert.match(result, /Start this workspace when you sign in/);
  assert.equal((await readRecord(join(path, "autostart.json"))).answered, true);
  assert.equal((await readRecord(join(path, "launcher.json"))).releaseId, target.releaseId);
  assert.equal((await localCommand(control, "status")).connected, true);
  const failed = await install("failed", "crash");
  const upgrade = await open(["3", "y", "y", "0"], failed, true);
  assert.match(upgrade, /previous version/i);
  assert.doesNotMatch(upgrade, /PRIVATE|Start this workspace when you sign in/);
  assert.equal(state.connections, 3);
  assert.equal(state.redeems, 1);
  assert.equal((await localCommand(control, "status")).dshState, "ready");
  assert.equal((await readRecord(join(path, "launcher.json"))).releaseId, target.releaseId);
});

test("a linked instance directory cannot redirect binding writes to another root", async t => {
  const { path, root, open, install, input } = await fixture(t);
  input.expiresAt = "2099-01-01T00:00:00Z";
  const target = await install();
  await mkdir(join(path, ".."), { recursive: true });
  await symlink(root, path, "junction");
  const output = await open(["0"], target, true);
  assert.doesNotMatch(output, /PREPARE/);
  assert.match(output, /permission|directory/i);
});

test("a launcher record copied from another instance cannot select a version offline", async t => {
  const { bind, install, path, open, control } = await fixture(t);
  await bind();
  const target = await install();
  await writePrivate(join(path, "launcher.json"), { ...target, format: 1, instanceId: randomUUID() });
  assert.match(await open(["1", "0"]), /repair/i);
  assert.equal(await localCommand(control, "status"), null);
});

test("interrupted pairing reuses the confirmed project only after the platform finds no receipt", async t => {
  const { root, open, state, install, input, path } = await platformServer(t);
  const target = await install();
  await assert.rejects(pair({ root, ...input, projectDirectory: root, releaseId: target.releaseId },
    async () => { throw new Error("connection lost"); }));
  const result = await open(["n", ""], target, true);
  assert.doesNotMatch(result, /Project directory/);
  assert.equal(state.redeems, 1);
  assert.ok(state.urls.findIndex(url => url.endsWith("/recover")) < state.urls.findIndex(url => url.endsWith("/redeem")));
  assert.equal((await readRecord(join(path, "identity", "active.json"))).projectDirectory, root);
});

test("revocation stops recovery and never offers another start using the same binding", async t => {
  const { root, open, state, install } = await platformServer(t);
  state.revoke = true;
  const output = await open([root, "y", "1", "0"], await install(), true);
  assert.match(output, /binding changed/i);
  assert.match(output, /rebind/i);
  assert.doesNotMatch(output, /PRIVATE|Select Start/);
  assert.equal(state.urls.filter(url => url.endsWith("/control-tickets")).length, 1);
});

test("an explicit rebind is confirmed before touching the current identity", async t => {
  const { bind, input, open, path, install } = await fixture(t);
  const identity = await bind();
  input.pairing = randomUUID();
  input.expectedGeneration = 1;
  input.expiresAt = "2099-01-01T00:00:00Z";
  const target = await install();
  assert.match(await open(["", ""], target, true), /Replace this device/);
  assert.deepEqual(await readRecord(join(path, "identity", "active.json")), identity);
  assert.equal(await readRecord(join(path, "identity", "pending.json")), null);
});

test("a newer rebind request can return to an older device but a stale confirmation cannot replace another binding", async t => {
  const { bind, input, open, path, install, state, root, manage } = await platformServer(t);
  const original = await bind();
  input.pairing = randomUUID();
  input.expectedGeneration = 2;
  state.generation = 3;
  state.instanceId = randomUUID();
  const target = await install();
  const output = await open(["y", root, "y", "n", ""], target, true);
  assert.match(output, /Replace this device/);
  assert.equal((await readRecord(join(path, "identity", "active.json"))).bindingGeneration, 3);
  const stale = await manage("pair", { ...input, project: root, offline: false, pairing: randomUUID(),
    expectedGeneration: 3, confirmedInstance: original.instanceId, confirmedPending: null });
  assert.equal(stale.ok, false);
  assert.equal(state.redeems, 1);
});

test("only explicit rebind after a stale receipt can replace an unrecovered pending key", async t => {
  const { root, open, state, install, input, path } = await platformServer(t);
  const target = await install();
  state.loseResponse = true;
  await open([root, "y", ""], target, true);
  const pending = join(path, "identity", "pending.json");
  const original = await readRecord(pending);
  state.loseResponse = false;
  state.stalePending = true;
  state.generation = 3;
  input.pairing = randomUUID();
  input.expectedGeneration = 2;
  state.recoveryDown = true;
  await open(["y", root, "y", "n", ""], target, true);
  assert.deepEqual(await readRecord(pending), original);
  state.recoveryDown = false;
  assert.match(await open(["n", ""], target, true), /Replace this device/);
  assert.deepEqual(await readRecord(pending), original);
  await open(["y", root, "y", "n", ""], target, true);
  assert.equal((await readRecord(join(path, "identity", "active.json"))).bindingGeneration, 3);
  assert.equal(state.redeems, 2);
});

test("three consecutive invalid proofs report denial and never offer rollback", { timeout: 12000 }, async t => {
  const { bind, open, state, install, path, instanceId } = await platformServer(t);
  await bind();
  const target = await install();
  await writePrivate(join(path, "launcher.json"), { ...target, format: 1, instanceId });
  state.invalidProof = true;
  const result = await open(["3", "y", "0"], await install("newer"), true);
  assert.match(result, /verification failed/i);
  assert.match(result, /rebind/i);
  assert.doesNotMatch(result, /previous version|PRIVATE/i);
  assert.equal(state.urls.filter(url => url.endsWith("/control-tickets")).length, 3);
});

test("first launch failure with a live supervisor points to restart", async t => {
  const { root, open, install } = await platformServer(t);
  const output = await open([root, "y", "0"], await install("broken", "crash"), true);
  assert.match(output, /Select 3/i);
  assert.doesNotMatch(output, /Select Start/);
});

test("a stale window cannot start or configure sign-in with a superseded launcher", async t => {
  const { bind, path, install, open, control, instanceId } = await fixture(t);
  await bind();
  const first = await install("first");
  const latest = await install("latest");
  const file = join(path, "launcher.json");
  const publish = target => writePrivate(file, { ...target, format: 1, instanceId });
  // Avoid changing a real system setting even if a regression reaches the toggle code.
  const unlock = await acquireLock(join(path, "run", "autostart.lock"));
  try {
    for (const choice of ["1", "4"]) {
      await publish(first);
      const output = await open([choice, "0"], null, false, "en", () => publish(latest));
      assert.match(output, /reopen/i);
      assert.equal(await localCommand(control, "status"), null);
      assert.equal(await readRecord(join(path, "autostart.json")), null);
    }
  } finally { await unlock(); }
});

test("a successful upgrade updates the open window's release before sign-in and further commands", async t => {
  const { bind, path, install, open, control, instanceId } = await platformServer(t);
  await bind();
  const first = await install("first");
  const latest = await install("latest");
  await writePrivate(join(path, "launcher.json"), { ...first, format: 1, instanceId });
  const output = await open(["3", "y", "n", "2", "y", "0"], latest, true);
  assert.doesNotMatch(output, /reopen/i);
  assert.equal((await readRecord(join(path, "launcher.json"))).releaseId, latest.releaseId);
  assert.equal((await readRecord(join(path, "autostart.json"))).answered, true);
  assert.equal(await localCommand(control, "status"), null);
});

test("start after local rebind replaces only a verified older supervisor and waits for its exit", async t => {
  const { bind, path, manage, control } = await fixture(t);
  const active = await bind();
  const next = { ...active, bindingGeneration: 2, instanceId: randomUUID() };
  await writePrivate(join(path, "identity", "active.json"), next);
  let stops = 0;
  let generation = 3;
  const close = await startLocalControl({ path: control,
    status: () => ({ bindingGeneration: generation, instanceId: active.instanceId }),
    stop() { stops++; setTimeout(close, 100); } });
  try {
    for (generation of [3, 2, undefined]) {
      assert.equal((await manage("start", { instanceId: next.instanceId })).ok, false);
      assert.equal(stops, 0);
    }
    generation = 1;
    assert.equal((await manage("start", { instanceId: next.instanceId })).ok, true);
    assert.equal(stops, 1);
    assert.equal((await localCommand(control, "status")).instanceId, next.instanceId);
  } finally { if (!stops) await close(); }
});

test("Enter proposes a dedicated project and creates it only after explicit confirmation", async t => {
  const { root, input, open, install, path } = await platformServer(t);
  const target = await install();
  input.name = "ly-win";
  const folder = join(root, "Mothership", input.name);
  const canceled = await open(["", "n", ""], target, true, "zh");
  assert.ok(canceled.includes(folder));
  await assert.rejects(realpath(folder), { code: "ENOENT" });
  await mkdir(folder, { recursive: true });
  const paired = await open(["", "y", "n", ""], target, true);
  assert.ok(paired.includes(folder + "-2"));
  assert.equal((await readRecord(join(path, "identity", "active.json"))).projectDirectory, folder + "-2");
  assert.equal(await realpath(folder + "-2"), folder + "-2");
});

test("an unsafe project name cannot escape Mothership and a linked parent still allows manual selection", async t => {
  const { root, input, open, install, path } = await platformServer(t);
  const target = await install();
  input.name = "../NUL.txt";
  const declined = await open(["", "n", ""], target, true);
  assert.ok(declined.includes(join(root, "Mothership", "workbench-" + input.workbench.slice(0, 8))));
  await symlink(root, join(root, "Mothership"), "junction");
  const chosen = await open([root, "y", "n", ""], target, true);
  assert.match(chosen, /paired/);
  assert.equal((await readRecord(join(path, "identity", "active.json"))).projectDirectory, root);
});
