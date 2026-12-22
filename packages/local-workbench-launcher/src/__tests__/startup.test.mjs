import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

async function launch(mode, check) {
  const path = await mkdtemp(join(tmpdir(), "mothership-start-"));
  const entry = fileURLToPath(new URL("./startup-fixture.mjs", import.meta.url));
  const child = fork(fileURLToPath(new URL("../supervisor/runtime.mjs", import.meta.url)), [], {
    execPath: "node", execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { ...process.env, MOTHERSHIP_TEST_STARTUP: mode },
  });
  const exit = once(child, "exit");
  const states = [];
  let failure;
  const ready = new Promise(resolve => child.on("message", msg => {
    states.push(msg.state);
    if (msg.state === "failed") failure = msg.startupFailure;
    if (msg.state === "ready") resolve();
  }));
  const starts = async () => (await readFile(join(path, "starts"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  const stop = () => { if (child.connected) child.send({ type: "stop" }); };
  try {
    child.send({ type: "start", path, entry, projectDirectory: path, identity: { platformOrigin: "http://localhost" },
      nativeReadyMs: 800 });
    if (mode === "cancel") {
      for (let i = 0; i < 100 && !(await starts()).length; i++) await sleep(20);
      stop();
    }
    await Promise.race([ready, exit, sleep(5000, null, { ref: false }).then(() => assert.fail("startup stalled"))]);
    if (mode === "cancel") return assert.equal((await starts()).length, 1);
    const record = await readFile(join(path, "run", mode === "retry" ? "startup.json" : "startup-failure.json"), "utf8");
    assert.doesNotMatch(record, /PRIVATE_SENTINEL|127\.0\.0\.1|cookie|token/i);
    const { attempts } = JSON.parse(record);
    if (mode !== "retry") assert.equal(failure, attempts.at(-1).result);
    assert.equal((await starts()).length, attempts.length);
    check(attempts, states);
  } finally {
    stop();
    await exit;
    await rm(path, { recursive: true, force: true });
  }
}

test("only native readiness timeout retries and stays starting until verified", () => launch("retry", (attempts, states) => {
  assert.deepEqual(attempts.map(a => a.result), ["NATIVE_READY_TIMEOUT", "READY"]);
  assert.ok(attempts[0].durationsMs.listen >= 700);
  for (const phase of ["prepare", "listen", "authenticate", "extensions"])
    assert.ok(Number.isInteger(attempts[1].durationsMs[phase]));
  assert.ok(!states.includes("failed"));
  assert.equal(states.at(-1), "ready");
}));

for (const [mode, results] of [
  ["timeout", ["NATIVE_READY_TIMEOUT", "NATIVE_READY_TIMEOUT"]],
  ["exit", ["NATIVE_PROCESS_EXITED"]],
  ["plugins", ["EXTENSIONS_FAILED"]],
]) test("bounded startup failure: " + mode, () => launch(mode, (attempts, states) => {
  assert.deepEqual(attempts.map(a => a.result), results);
  assert.equal(states.at(-1), "failed");
  assert.ok(!states.includes("ready"));
}));

test("stop during readiness prevents retry", () => launch("cancel"));
