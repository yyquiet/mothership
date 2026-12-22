import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSupervisorRuntime } from "../supervisor/runtime-process.mjs";
import * as logs from "../supervisor/startup-log.mjs";

const metadata = { version: "1.0.0", dependencies: { "@deepseek-ai/dsh": "0.2.2-rc.5" } };

test("a failed native launch retains a safe, local, actionable error report", async () => {
  const root = await mkdtemp(join(tmpdir(), "launcher logs "));
  const status = { connected: true, dshState: "failed" };
  const runtime = await createSupervisorRuntime({ path: root, identity: { projectDirectory: root, platformOrigin: "http://localhost" },
    entry: fileURLToPath(new URL("./crash-fixture.mjs", import.meta.url)), signal: AbortSignal.timeout(5000),
    changed() {}, logs: { root, metadata },
    onStartupFailure(reason, file) { Object.assign(status, { startupFailure: reason, startupLog: file }); },
  });
  try {
    await assert.rejects(runtime.start());
    assert.equal(status.startupFailure, "NATIVE_PROCESS_EXITED");
    assert.ok(status.startupLog);
    const path = join(root, "Logs", status.startupLog);
    const report = await readFile(path, "utf8");
    assert.match(report, /EADDRINUSE/);
    assert.match(report, /native-entry.mjs:\d+:\d+/);
    assert.match(report, /<script>:\d+:\d+/);
    assert.match(report, /exitCode=1/);
    assert.match(report, /0.2.2-rc.5/);
    assert.doesNotMatch(report, /PRIVATE|Bearer|password|cookie|https?:|@example|\.pem|secret/i);
    assert.ok(!report.includes(root));
    assert.ok(!JSON.stringify(await runtime.command("diagnostic")).includes(status.startupLog));
    for (const lang of ["zh", "en"]) {
      const text = await logs.localStatusText(root, status, lang);
      assert.ok(text.endsWith(path));
      assert.match(text, lang === "zh" ? /日志/ : /log/i);
    }
    assert.ok(!(await logs.localStatusText(root, { ...status, dshState: "ready" })).includes(path));
    assert.ok(!(await logs.localStatusText(root, { ...status, startupLog: "../run/control.json" })).includes("control.json"));
    await rm(path);
    assert.ok(!(await logs.localStatusText(root, status)).includes(path));
  } finally { await runtime.stop(); await rm(root, { recursive: true, force: true }); }
});

test("stack locations never copy URL components, workspace filenames or arbitrary signal names", async () => {
  const root = await mkdtemp(join(tmpdir(), "log-redaction-"));
  try {
    const name = await logs.saveStartupLog({ root, metadata }, {
      worker: { signal: "SIGSECRET" },
      stderr: [
        "    at request (https://host/item?next=/privatekey:12:5)",
        "    at start (file:///home/user/confidential-client.js:23:5)",
        "    at listen (node:net:87:4)",
        "    at async processTicksAndRejections (node:internal/process/task_queues:90:21)",
      ].join("\n"),
    });
    const report = await readFile(join(root, "Logs", name), "utf8");
    assert.doesNotMatch(report, /privatekey|confidential|SIGSECRET|https:|file:/);
    assert.match(report, /net:87:4/);
    assert.match(report, /task_queues:90:21/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rotation removes only launcher reports, leaving the ten newest and unrelated files", async () => {
  const root = await mkdtemp(join(tmpdir(), "log-limit-"));
  const dir = join(root, "Logs");
  try {
    const save = () => logs.saveStartupLog({ root, metadata }, { result: "START_FAILED" });
    await save();
    await writeFile(join(dir, "startup-mine.log"), "keep");
    for (let i = 0; i < 12; i++) await save();
    assert.equal((await readdir(dir)).length, 11);
    assert.equal(await readFile(join(dir, "startup-mine.log"), "utf8"), "keep");
    await rm(dir, { recursive: true });
    await writeFile(dir, "not a directory");
    assert.equal(await save(), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
