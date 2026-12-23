import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deviceDiagnostic, errorText, runtimeDiagnostic, statusText } from "../diagnostics.mjs";
import { messages, terminalLanguage, text } from "../messages.mjs";
import { instancePath } from "../instance/identity.mjs";
import { startLocalControl } from "../supervisor/local-control.mjs";
import { platformClient, PlatformError } from "../transport/platform.mjs";

const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
const marker = "PRIVATE_SENTINEL";
const workbench = randomUUID();
const requestId = randomUUID();
const code = randomBytes(32).toString("base64url");
const trace = { "X-Request-Id": requestId };

test("system language precedence, fallback and paired, complete launcher templates", () => {
  assert.equal(terminalLanguage({ LC_ALL: "EN_gb.UTF-8", LC_MESSAGES: "zh_CN", LANG: "zh" }), "en");
  assert.equal(terminalLanguage({ LC_MESSAGES: "zh-Hans", LANG: "en" }), "zh");
  for (const locale of ["C", "fr_FR", "english", "enough"]) assert.equal(terminalLanguage({ LANG: locale }), "zh");
  for (const [key, pair] of Object.entries(messages)) {
    assert.match(key, /^[A-Z]+(?:_[A-Z]+)*$/);
    assert.equal(pair.length, 2, key);
    assert.match(pair[0], /\p{Script=Han}/u, key);
    assert.match(pair[1], /[a-z]/i, key);
    assert.doesNotMatch(pair[1], /\p{Script=Han}/u, key);
    assert.doesNotMatch(pair.join(""), /[{}]/, key);
  }
});

test("only known status/code pairs from traced device responses can select a device translation", async () => {
  const cases = [
    [400, "INVALID_REQUEST", "ARGUMENTS"], [401, "INVALID_PROOF"], [403, "ACCESS_REVOKED"],
    [404, "NOT_FOUND"], [404, "REDEMPTION_NOT_FOUND", "PAIR_PENDING"], [409, "GENERATION_CHANGED"],
    [409, "PAIRING_CONSUMED"], [410, "PAIRING_EXPIRED"], [410, "PAIRING_SUPERSEDED"],
    [429, "RATE_LIMITED"], [503, "BUSY"], [500, "PAIRING_EXPIRED", "REQUEST"],
    [409, "ROLLBACK_FAILED", "REQUEST"], [409, "FUTURE_CODE", "REQUEST"],
  ];
  for (const [status, code, key = code] of cases) {
    const error = { code, message: marker, details: { params: { lng: marker, defaultValue: marker } } };
    const request = platformClient("https://fixture.invalid", async () =>
      Response.json({ requestId, error }, { status, headers: trace }));
    const result = await request("/challenges", {}).catch(value => value);
    assert.equal(result.status, status);
    assert.equal(result.code, code);
    assert.deepEqual(deviceDiagnostic(result), { key, requestId });
    for (const lang of ["en", "zh"]) {
      assert.ok(Object.hasOwn(messages, key));
      assert.equal(errorText(result, lang), text(key, lang) + " (" + text("REQUEST_ID", lang) + " " + requestId + ")");
    }
    assert.ok(!JSON.stringify(result).includes(marker));
  }
  for (const headers of [{ "X-Request-Id": randomUUID() }, { "Content-Type": "text/html" }]) {
    const request = platformClient("https://fixture.invalid", async () =>
      Response.json({ requestId, error: { code: "GENERATION_CHANGED", message: marker } }, { status: 409, headers }));
    const result = await request("/control-tickets", {}).catch(value => value);
    assert.equal(result.code, undefined);
    assert.equal(result.requestId, undefined);
    assert.equal(errorText(result, "en"), text("REQUEST", "en"));
  }
  assert.equal(errorText(new PlatformError(500, marker, marker), "zh"), text("REQUEST", "zh"));
  assert.equal(errorText(Object.assign(new Error(marker), { code: "ACCESS_REVOKED" }), "en"), text("FAILURE", "en"));
  const timeout = platformClient("https://fixture.invalid", async () => { throw new DOMException(marker, "TimeoutError"); });
  assert.equal(errorText(await timeout("/challenges", {}).catch(e => e), "en"), text("TIMEOUT", "en"));
});

function execute(root, locale, args, input) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, LC_ALL: locale, MOTHERSHIP_LOCAL_WORKBENCH_ROOT: root };
    const child = execFile("node", [cli, ...args], { env, timeout: 8000 }, (error, stdout, stderr) => {
      if (error && error.code !== 1) return reject(error);
      resolve({ exit: error?.code ?? 0, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.stdin.end(input);
  });
}

test("CLI separates status and errors, accepts legacy status and never echoes input or stored data", async () => {
  const root = await mkdtemp(join(tmpdir(), "launcher-cli-"));
  const platform = "http://127.0.0.1";
  const path = instancePath(root, platform, workbench);
  const args = ["--platform", platform, "--workbench", workbench];
  let close;
  try {
    for (const lang of ["en", "zh"]) {
      const expect = async (action, key, exit = 0, extra = [], input) => {
        const result = await execute(root, lang, [action, ...args, ...extra], input);
        const line = text(key, lang);
        assert.deepEqual(result, { exit, stdout: exit ? "" : line, stderr: exit ? line : "" });
      };
      await expect("status", "NOT_INSTALLED");
      await expect("stop", "ALREADY_OFFLINE");
      await expect("resume", "BINDING", 1);
      await expect("toggle-autostart", "BINDING", 1);
      await expect("login", "BINDING", 1, ["--root", root, "--instance", randomUUID()]);
      await expect("supervise", "BINDING", 1);
      await expect(marker, "ACTION", 1);
      await expect("status", "ARGUMENTS", 1, ["--" + marker]);
      await expect("pair", "PAIR_CODE", 1, ["--pairing", randomUUID()], marker + "\n");
      await expect("pair", "PROJECT", 1, ["--pairing", randomUUID(), "--project", join(root, marker)], code + "\n");
    }
    assert.deepEqual(await execute(root, "en", ["self-check"]), { exit: 0, stdout: "", stderr: "" });
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "config.json"), marker);
    assert.deepEqual(await execute(root, "en", ["status", ...args]), { exit: 1, stdout: "", stderr: text("FAILURE", "en") });
    const status = { connected: true, dshState: "ready" };
    close = await startLocalControl({ path: join(path, "run", "control.json"), status: () => status, stop: () => close() });
    assert.equal((await execute(root, "fr", ["status", ...args])).stdout, text("READY", "zh"));
    status.runtime = runtimeDiagnostic({ operation: { phase: "rolledBack", errorCode: "START_FAILED", detail: marker } }, "ready");
    for (const lang of ["zh", "en"]) {
      const result = await execute(root, lang, ["status", ...args]);
      assert.equal(result.stdout, ["READY", "ROLLED_BACK", "START_FAILED"].map(key => text(key, lang)).join(" "));
    }
    assert.equal((await execute(root, "en", ["stop", ...args])).stdout, text("STOPPED", "en"));
    close = undefined;
  } finally {
    await close?.();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

test("a failed launch explains the next action once in the current terminal language", () => {
  const status = { connected: true, dshState: "failed", runtime: { errorCode: "START_FAILED" } };
  for (const [reason, zh, en] of [
    ["NATIVE_READY_TIMEOUT", /60 秒.*重试/, /60 seconds.*retr/i],
    ["NATIVE_PROCESS_EXITED", /提前退出/, /exited/i],
    ["EXTENSIONS_FAILED", /扩展/, /extension/i],
    ["RESOURCE_SYNC_FAILED", /资源/, /resource/i],
    ["PREPARE_FAILED", /准备/, /prepare/i],
    [marker, /启动/, /start/i],
  ]) {
    const failed = { ...status, startupFailure: reason };
    const chinese = statusText(failed, "zh");
    const english = statusText(failed, "en");
    assert.match(chinese, zh);
    assert.match(english, en);
    assert.match(chinese, /无需重新配对.*我的工作台.*重新检查并启动/);
    assert.match(english, /pair.*My workspace.*Check and start/i);
    assert.doesNotMatch(chinese + english, /PRIVATE_SENTINEL|START_FAILED|运行包启动失败|Runtime startup failed/);
    assert.equal(chinese.split("\n").length, 2);
    assert.equal(english.split("\n").length, 2);
  }
  assert.match(statusText({ ...status, runtime: undefined }, "zh"), /重启 DSH/);
  assert.doesNotMatch(statusText({ ...status, connected: false }, "zh"), /重新检查并启动/);
});

test("only current runtime failures and terminal operations can appear in status", () => {
  for (const phase of ["ready", "rollingBack", "preparing", "restarting"]) {
    assert.equal(runtimeDiagnostic({ operation: { phase, errorCode: "START_FAILED" } }, "ready"), undefined);
  }
  const state = { dshState: "failed", connected: true };
  for (const lastError of ["DOWNLOAD_FAILED", "INTEGRITY_FAILED", "INCOMPATIBLE_BASE",
    "STOP_FAILED", "ROLLBACK_FAILED", "RELEASE_CHANGED", "INTERRUPTED"]) {
    const runtime = runtimeDiagnostic({ lastError }, "failed");
    assert.ok(Object.hasOwn(messages, lastError));
    assert.equal(statusText({ ...state, runtime }, "en"), text("DSH_FAILED", "en") + " " + text(lastError, "en"));
  }
  const runtime = runtimeDiagnostic({ operation: { phase: "failed", errorCode: "ACCESS_REVOKED" } }, "ready");
  assert.equal(statusText({ ...state, dshState: "ready", runtime }, "zh"), text("READY", "zh") + " " + text("UPDATE_FAILED", "zh"));
});

test("a real detached supervisor reports fast generation denial once, without retrying or printing the server body", async () => {
  const root = await mkdtemp(join(tmpdir(), "launcher-device-"));
  let denied = 0;
  let expired = true;
  const server = createServer(async (request, response) => {
    for await (const _ of request) { /* drain */ }
    const challenge = request.url.endsWith("/challenges");
    const data = challenge ? { challengeId: randomUUID(), nonce: randomBytes(32).toString("base64url"),
      expiresAt: new Date(Date.now() + 60000).toISOString() } : { workbenchId: workbench, bindingGeneration: 1, instanceId: randomUUID() };
    const reject = !challenge && (expired || request.url.endsWith("/control-tickets"));
    if (reject) denied++;
    const error = { code: expired ? "PAIRING_EXPIRED" : "GENERATION_CHANGED", message: marker, details: { params: { marker } } };
    response.writeHead(reject ? expired ? 410 : 409 : 200, { ...trace, "Content-Type": "application/json" });
    response.end(JSON.stringify(reject ? { requestId, error } : { requestId, data }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const platform = "http://127.0.0.1:" + server.address().port;
    for (const [lang, key] of [["zh", "PAIRING_EXPIRED"], ["en", "GENERATION_CHANGED"]]) {
      const result = await execute(root, lang, ["pair", "--platform", platform, "--workbench", workbench, "--pairing", randomUUID()], code + "\n");
      assert.deepEqual(result, { exit: 1, stdout: "", stderr: text(key, lang) + " (" + text("REQUEST_ID", lang) + " " + requestId + ")" });
      expired = false;
    }
    assert.equal(denied, 2);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);
