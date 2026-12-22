import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const home = await mkdtemp(join(tmpdir(), "mothership-appearance-probe-"));
const key = "a".repeat(43);
const appearance = !process.argv.includes("--disabled");
const address = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal)?.address;
const child = spawn("node", ["/opt/mothership/relay.mjs"], {
  env: { ...process.env, DSH_HOME: home, DSH_AGENTS_HOME: join(home, "agents"), MOTHERSHIP_RELAY_KEY: key,
    MOTHERSHIP_CONSOLE_URL: "https://console.example.test", MOTHERSHIP_RESOURCE_ORIGIN: "", MOTHERSHIP_RESOURCE_TOKEN: "",
    MOTHERSHIP_DSH_APPEARANCE: String(appearance) },
  stdio: "ignore",
});
const local = (path, headers = {}, method = "GET") => fetch("http://" + address + ":3080" + path, {
  method, headers: { "x-mothership-relay-key": key, ...headers }, signal: AbortSignal.timeout(8000),
});
try {
  const deadline = Date.now() + 45_000;
  let ready = false;
  do {
    ready = (await local("/__mothership/ready").catch(() => null))?.status === 204;
    if (!ready) await sleep(200);
  } while (!ready && Date.now() < deadline);
  assert(ready, "native DSH starts with the appearance extension");
  assert.equal((await (await local("/__mothership/diagnostic")).json()).sync, "disabled");
  const { cookie } = await (await local("/__mothership/session", {}, "POST")).json();
  const response = await local("/", { "x-mothership-dsh-cookie": cookie });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.equal(html.includes("@mothership/dsh-appearance"), appearance, "the native boot graph follows appearance enablement");
  assert.equal(html.includes("@mothership/dsh-workbench"), appearance);
  assert.equal(html.includes("--ms-paper"), appearance, "first paint follows appearance enablement");
  assert(!html.includes(key), "relay credentials stay outside browser boot data");
  const boot = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1])
    .find(text => /^\s*globalThis\["__DSH_BOOT__"\]/.test(text));
  assert(boot, "native index exposes the boot graph");
  const globals = {};
  runInNewContext(boot, { globalThis: globals });
  const entries = globals.__DSH_BOOT__.entries;
  assert(!entries.some(row => row.id === "@deepseek-ai/dsh-client-ui-settings-account"), "managed workspaces omit official sign-in and feedback UI");
  assert(!entries.some(row => row.id === "@deepseek-ai/dsh-client-ui-account-notifications"), "managed workspaces omit dependent official account notifications");
  assert(entries.some(row => row.id === "@deepseek-ai/dsh-client-ui-settings-general"), "native settings remain available without the account menu");
  if (appearance) {
    const entry = globals.__DSH_BOOT__.entries.find(row => row.id === "@mothership/dsh-appearance");
    // Native artifacts require the graph's revision; a handwritten combo URL deliberately returns 404.
    const bundle = await local("/" + entry.url.replace(/^\//, ""), { "x-mothership-dsh-cookie": cookie });
    assert.equal(bundle.status, 200);
    assert((await bundle.text()).includes("window.__ModuleLoader__.load"), "the extension is served through native client modules");
  }
  console.log("Native DSH appearance " + (appearance ? "boot and bundle" : "rollback") + " probe passed (no enterprise resources).");
} finally {
  child.kill("SIGTERM");
  await sleep(500);
  await rm(home, { recursive: true, force: true });
}
