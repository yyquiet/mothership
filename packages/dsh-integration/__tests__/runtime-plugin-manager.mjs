import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { runInNewContext } from "node:vm";
import { bundleName, bundleVersion, packBundle, probeRemote } from "./plugin-bundle-fixture.mjs";

const generate = process.argv.includes("--generate-catalog");
// BuildKit's network=none can lack even a loopback route. During image builds run
// only the trusted catalog reader, with both servers bound to loopback and no fixture installation.
const building = process.argv.includes("--build-catalog") && (generate || process.argv.includes("--catalog"));
const address = building ? "127.0.0.1" : Object.values(networkInterfaces()).flat()
  .find(entry => entry.family === "IPv4" && !entry.internal)?.address ?? "127.0.0.1";
if (!building) {
  const ipv4Routes = (await readFile("/proc/net/route", "utf8")).trim().split("\n").slice(1);
  assert(!ipv4Routes.some(row => row.trim().split(/\s+/)[1] === "00000000"), "Use an internal Docker network with no IPv4 default route");
  const ipv6Routes = (await readFile("/proc/net/ipv6_route", "utf8")).trim().split("\n");
  assert(!ipv6Routes.some(row => /^0{32}\s+00\s/.test(row) && !row.endsWith(" lo")), "Use an internal Docker network with no IPv6 default route");
  await assert.rejects(fetch("http://198.51.100.1", { signal: AbortSignal.timeout(2000) }),
    error => error.cause?.code === "ENETUNREACH", "The kernel denies a connection beyond the test network");
}
const dshVersion = execFileSync("dsh", ["--version"], { encoding: "utf8" }).trim();
if (!generate && !process.argv.includes("--base-catalog") && !process.argv.includes("--catalog"))
  assert.equal(dshVersion, "0.2.2-rc.5");

const home = await mkdtemp(join(tmpdir(), "mothership-plugin-manager-probe-"));
const relayKey = randomBytes(32).toString("base64url");
let relay;
let cookie;
const baseCatalog = generate || process.argv.includes("--base-catalog");

function local(path, init = {}) {
  return fetch(`http://${address}:3080${path}`, {
    ...init,
    headers: { "x-mothership-relay-key": relayKey, ...init.headers },
    signal: AbortSignal.timeout(30_000),
  });
}

async function startRelay() {
  relay = spawn("node", ["/opt/mothership/relay.mjs"], {
    env: {
      PATH: process.env.PATH, HOME: home, DSH_HOME: home, DSH_AGENTS_HOME: join(home, "agents"),
      MOTHERSHIP_RELAY_KEY: relayKey, ...(building ? { MS_BUILD_CATALOG: "1", DSH_TELEMETRY_ENABLED: "false" } : {}), ...(baseCatalog ? { MOTHERSHIP_DSH_APPEARANCE: "false" } : {}),
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const deadline = Date.now() + 45_000;
  let ready;
  do {
    assert.equal(relay.exitCode, null, "relay must stay running");
    const response = await local("/__mothership/ready").catch(() => null);
    ready = response?.status === 204;
    if (!ready) await sleep(200);
  } while (!ready && Date.now() < deadline);
  assert(ready, "native DSH starts with the default profile");
  const session = await local("/__mothership/session", { method: "POST" });
  assert.equal(session.status, 200);
  ({ cookie } = await session.json());
  assert(cookie, "relay returns a native DSH session");
}

async function stopRelay() {
  if (!relay || relay.exitCode !== null || relay.signalCode !== null) return;
  const exited = once(relay, "exit");
  const timer = setTimeout(() => relay.kill("SIGKILL"), 6000);
  relay.kill("SIGTERM");
  try { await exited; } finally { clearTimeout(timer); }
}

async function requestRpc(method, args) {
  const rpcId = randomUUID();
  const response = await local("/api/" + method, {
    method: "POST",
    headers: { "x-mothership-dsh-cookie": cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args } }),
  });
  return { response, rpcId };
}

async function readRpc({ response, rpcId }, method) {
  assert.equal(response.status, 200, method);
  const envelope = await response.json();
  assert.equal(envelope.type, "server-response");
  assert.equal(envelope.rpcId, rpcId);
  return envelope.result;
}

async function rpc(method, args = {}) {
  const result = await readRpc(await requestRpc(method, args), method);
  assert(result.ok, method + " " + JSON.stringify(result.error));
  return result.value;
}

async function assertRemoteUnavailable(previouslyActive) {
  const call = await requestRpc(probeRemote, {});
  if (previouslyActive) {
    const result = await readRpc(call, probeRemote);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "gateway/definition-unavailable");
  } else {
    assert.equal(call.response.status, 404, "A never-activated Remote has no route");
    await call.response.body?.cancel();
  }
}

async function bootGraph() {
  const page = await local("/", { headers: { "x-mothership-dsh-cookie": cookie } });
  assert.equal(page.status, 200);
  const boot = [...(await page.text()).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
    .map(match => match[1]).find(script => /^\s*globalThis\["__DSH_BOOT__"\]/.test(script));
  assert(boot, "The native web page supplies a Client boot graph");
  const globals = {};
  runInNewContext(boot, { globalThis: globals }, { timeout: 1000 });
  return globals.__DSH_BOOT__;
}

const bootEntries = async () => (await bootGraph()).entries;

const findBundle = async () => (await rpc("pluginManager/listBundles")).find(bundle => bundle.name === bundleName);
const dshPid = async () => (await readFile(`/proc/${relay.pid}/task/${relay.pid}/children`, "utf8")).trim();

function assertApplied(receipt, { stage, target, enabled }) {
  assert.equal(receipt.application, "applied", JSON.stringify(receipt));
  assert.equal(receipt.changed, true);
  assert.equal(receipt.stage, stage);
  assert.equal(receipt.target, target);
  assert.equal(receipt.enabled, enabled);
  assert.equal(receipt.error, undefined);
}

/** Exercise install, hot activation and durable withdrawal through the native RPC. */
async function verifyPackages() {
  const spec = await packBundle(home);
  const expected = { name: bundleName, version: bundleVersion };
  await startRelay();
  const pid = await dshPid();
  assert.match(pid, /^\d+$/);
  assert.equal(await findBundle(), undefined);
  assert((await bootEntries()).some(entry => entry.id === "@deepseek-ai/dsh-client-ui-plugin-manager"));
  await assertRemoteUnavailable(false);

  const mismatch = await rpc("pluginManager/installBundle", { spec, options: { enabled: false, expected: { ...expected, version: "2.0.0" } } });
  assert.equal(mismatch.application, "failed", JSON.stringify(mismatch));
  assert.equal(mismatch.error?.code, "unexpected-package");
  assert.equal(await findBundle(), undefined);

  const install = await rpc("pluginManager/installBundle", { spec, options: { expected } });
  assertApplied(install, { stage: "enable", target: bundleName, enabled: true });
  assert.equal(install.bundle, bundleName);
  assert.equal(install.version, bundleVersion);
  assert.equal(install.packageResult?.exitCode, 0);
  const active = await findBundle();
  assert.equal(active?.enabled, true);
  assert.equal(active.installed, true);
  assert.equal(active.version, bundleVersion);
  assert.deepEqual(await rpc(probeRemote), { contribution: "mothership-plugin-manager-probe", sharedSdk: true, sharedCordis: true });
  const client = (await bootEntries()).find(entry => entry.id === bundleName);
  assert(client, "A new native Client boot graph contains the enabled bundle");
  const asset = await local("/" + client.url.replace(/^\//, ""), { headers: { "x-mothership-dsh-cookie": cookie } });
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /window\.__ModuleLoader__\.load/);

  const disable = await rpc("pluginManager/setBundleEnabled", { name: bundleName, enabled: false });
  assertApplied(disable, { stage: "enable", target: bundleName, enabled: false });
  assert.equal((await findBundle())?.enabled, false);
  await assertRemoteUnavailable(true);
  assert(!(await bootEntries()).some(entry => entry.id === bundleName));
  assert.equal(await dshPid(), pid, "Install and disable use the same DSH process");

  await stopRelay();
  await startRelay();
  assert.equal((await findBundle())?.enabled, false);
  await assertRemoteUnavailable(false);
  assert(!(await bootEntries()).some(entry => entry.id === bundleName));

  const removal = await rpc("pluginManager/removeBundle", { name: bundleName });
  assert.equal(removal.application, "applied", JSON.stringify(removal));
  assert.equal(await findBundle(), undefined);

  const marker = join(home, "lifecycle-ran");
  const scripted = await packBundle(join(home, "scripted"), marker);
  const blocked = await rpc("pluginManager/installBundle", { spec: scripted, options: { enabled: false, expected } });
  assert.equal(blocked.application, "failed", JSON.stringify(blocked));
  assert.equal(blocked.packageResult?.kind, "build-blocked", JSON.stringify(blocked));
  await assert.rejects(readFile(marker), { code: "ENOENT" }, "The unapproved postinstall script did not run");
  assert.equal(await findBundle(), undefined);

  const staged = await rpc("pluginManager/installBundle", { spec, options: { enabled: false, expected } });
  assertApplied(staged, { stage: "enable", target: bundleName, enabled: false });
  assert.equal((await findBundle())?.installed, true);
  assert.equal((await findBundle())?.enabled, false);
  await assertRemoteUnavailable(false);
  assert(!(await bootEntries()).some(entry => entry.id === bundleName));
  const enable = await rpc("pluginManager/setBundleEnabled", { name: bundleName, enabled: true });
  assertApplied(enable, { stage: "enable", target: bundleName, enabled: true });
  assert.equal((await findBundle())?.enabled, true);
  assert.deepEqual(await rpc(probeRemote), { contribution: "mothership-plugin-manager-probe", sharedSdk: true, sharedCordis: true });
  const { runTemplates } = await import("./native-template-probe.mjs");
  await runTemplates(home,rpc,bootEntries,cookie,process.argv.includes("--browser-probe"));
  console.log("PASS: native offline install with bundled dependency, version check, blocked install script, staged activation, and persistent hot withdrawal.");
}

try {
  if (baseCatalog || process.argv.includes("--catalog")) {
    await startRelay();
    const { imageCatalog } = await import("./plugin-image-catalog.mjs");
    const actual = await imageCatalog(home, await bootGraph(), await rpc("pluginInventory/list"));
    assert.equal(actual.dshVersion, dshVersion);
    const definition = JSON.parse(await readFile("/opt/mothership/injection.json", "utf8"));
    const managed = definition.entries.filter(row => row.when === "appearance" && row.client).map(row => row.client);
    if (generate) {
      // The pristine tree has no managed code yet. Recheck these clients on the final probes image.
      actual.clientGraph = [...actual.clientGraph, ...managed].sort();
    } else if (baseCatalog) {
      const expected = JSON.parse(await readFile("/catalog.json", "utf8"));
      expected.clientGraph = expected.clientGraph.filter(id => !managed.includes(id));
      const mismatches = Object.keys(expected).filter(key => !isDeepStrictEqual(actual[key], expected[key]));
      assert.equal(mismatches.length, 0, "Native cloud base differs from the reviewed catalog: " + mismatches.join(", "));
    }
    console.log(JSON.stringify(actual, null, 2));
  } else {
    await verifyPackages();
  }
} finally {
  await stopRelay();
  await rm(home, { recursive: true, force: true });
}
