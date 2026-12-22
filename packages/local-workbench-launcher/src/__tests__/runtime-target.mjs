import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// Exercise the actual Node IPC protocol and the signed release's shared update engine.
const [, , launcher, platformOrigin = "https://console.example", update] = process.argv;
const { createSupervisorRuntime } = await import(pathToFileURL(join(launcher, "src/supervisor/runtime-process.mjs")));
const path = join(launcher, "instance");
const identity = { instanceId: randomUUID(), workbenchId: randomUUID(), platformOrigin,
  projectDirectory: launcher };
const entry = fileURLToPath(new URL("./native-fixture.mjs", import.meta.url));
const credentialFile = join(path, "run", "runtime.json");
const startup = async (name = "startup.json") => JSON.parse(await readFile(join(path, "run", name), "utf8"));
const events = [];
const runtime = await createSupervisorRuntime({ path, identity, entry, credentialFile, signal: new AbortController().signal,
  changed() { events.push({ state: runtime.state(), target: runtime.target() }); },
});
async function checkNativeReport() {
  const { origin, cookie } = runtime.target();
  const report = await fetch(origin + "/node-report", { headers: { cookie } }).then(response => response.json());
  const linux = process.platform === "linux";
  assert.deepEqual(report.execArgv, linux ? ["--report-exclude-network"] : []);
  if (linux) assert.equal(report.excludeNetwork, true);
}
try {
  assert.equal(Boolean(runtime.signed), Boolean(update));
  const start = runtime.start();
  assert.equal(runtime.target(), undefined);
  await start;
  assert.equal(runtime.state(), "ready");
  assert.equal((await startup()).readyMs, 60_000);
  await checkNativeReport();
  const initial = runtime.target();
  assert.match(initial.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && runtime.target()?.cookie === initial.cookie) await sleep(20);
  const { origin, cookie } = runtime.target();
  assert.equal(origin, initial.origin);
  assert.notEqual(cookie, initial.cookie);
  assert.equal((await fetch(origin + "/whoami", { headers: { cookie } })).status, 200);
  assert.equal(JSON.stringify(await runtime.command("diagnostic")).includes(cookie), false);
  const restart = runtime.restart();
  assert.equal(runtime.target(), undefined);
  await restart;
  assert.equal(runtime.state(), "ready");
  assert.notEqual(runtime.target().cookie, cookie);
  await checkNativeReport();
  if (update) {
    const release = JSON.parse(update);
    const current = (await runtime.command("diagnostic")).body.runtimeUpdate.runningSha256;
    const before = runtime.target();
    const result = await runtime.command("update", { requestId: randomUUID(), expectedInstanceId: identity.instanceId,
      expectedRunningSha256: current, expectedRecommendedSha256: release.sha256, release });
    assert.equal(result.status, 202);
    await runtime.idle();
    const diagnostic = (await runtime.command("diagnostic")).body.runtimeUpdate;
    assert.equal(diagnostic.operation.phase, "rolledBack");
    assert.equal((await startup("startup-failure.json")).attempts[0].result, "EXTENSIONS_FAILED");
    assert.deepEqual(runtime.diagnostic(), { phase: "rolledBack", errorCode: "START_FAILED" });
    assert.equal(diagnostic.runningSha256, current);
    assert.notEqual(runtime.target().cookie, before.cookie);
  }
  assert.ok(events.some(event => event.target?.cookie === cookie));
  assert.ok(events.every(event => event.state === "ready" || !event.target));
} finally { await runtime.stop(); }
assert.equal(runtime.target(), undefined);

// The new runtime must not send a native target to an older fixed supervisor.
const child = fork(join(launcher, "src/supervisor/runtime.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
try {
  const ready = new Promise(resolve => child.on("message", msg => { if (msg.state === "ready") resolve(msg); }));
  child.send({ type: "start", path, projectDirectory: launcher, entry, credentialFile, identity });
  assert.deepEqual(await ready, { state: "ready" });
  assert.equal((await startup()).readyMs, 35_000);
} finally {
  const exit = once(child, "exit");
  child.send({ type: "stop" });
  await exit;
}
