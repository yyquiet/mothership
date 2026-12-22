import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const home = await mkdtemp(join(tmpdir(), "mothership-resource-viewer-probe-"));
const key = "r".repeat(43), runtimeToken = "fixture-runtime-not-browser";
const origin = createServer((request, response) => {
  if (request.headers.authorization !== "Bearer " + runtimeToken || request.url !== "/api/v1/runtime/manifest") {
    response.writeHead(403).end();
    return;
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ requestId: crypto.randomUUID(), data: { format: 1, defaultModel: null, models: [], skills: [], directSkillIds: [], mcp: [], agents: [] } }));
});
await new Promise(resolve => origin.listen(0, "127.0.0.1", resolve));
const originPort = origin.address().port;
const appearance = !process.argv.includes("--disabled-appearance");
const address = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal)?.address;
const child = spawn("node", ["/opt/mothership/relay.mjs"], {
  env: { ...process.env, DSH_HOME: home, DSH_AGENTS_HOME: join(home, "agents"), MOTHERSHIP_RELAY_KEY: key,
    MOTHERSHIP_RESOURCE_ORIGIN: `http://127.0.0.1:${originPort}`, MOTHERSHIP_RESOURCE_TOKEN: runtimeToken,
    MOTHERSHIP_DSH_APPEARANCE: String(appearance) }, stdio: "ignore",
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
  assert(ready, "native DSH starts with the resource viewer extension");
  const { cookie } = await (await local("/__mothership/session", {}, "POST")).json();
  const html = await (await local("/", { "x-mothership-dsh-cookie": cookie })).text();
  assert(!html.includes(runtimeToken), "runtime bearer stays outside browser boot data");
  assert(!html.includes(key), "relay key stays outside browser boot data");
  const boot = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1])
    .find(text => /^\s*globalThis\["__DSH_BOOT__"\]/.test(text));
  assert(boot, "native boot graph is available");
  const globals = {};
  runInNewContext(boot, { globalThis: globals });
  const graph = globals.__DSH_BOOT__;
  assert(!graph.entries.some(row => row.id === "@deepseek-ai/dsh-client-ui-settings-account"), "enterprise resources do not restore official sign-in or feedback UI");
  assert(!graph.entries.some(row => row.id === "@deepseek-ai/dsh-client-ui-account-notifications"), "official account notifications remain disabled");
  assert(graph.entries.some(row => row.id === "@deepseek-ai/dsh-client-ui-settings-general"), "native settings remain available");
  assert.equal(graph.entries.some(row => row.id === "@mothership/dsh-appearance"), appearance);
  assert.equal(graph.entries.some(row => row.id === "@mothership/dsh-workbench"), appearance);
  assert(graph.entries.some(row => row.id === "@mothership/dsh-app-export"));
  const entry = graph.entries.find(row => row.id === "@mothership/dsh-resources");
  assert(entry, "resource viewer remains in the native client graph independently of appearance");
  const bundle = await local("/" + entry.url.replace(/^\//, ""), { "x-mothership-dsh-cookie": cookie });
  assert.equal(bundle.status, 200);
  assert((await bundle.text()).includes("window.__ModuleLoader__.load"), "native module loader serves the resource client");
  console.log(`Native DSH resource viewer boot and client probe passed (appearance ${appearance ? "enabled" : "disabled"}).`);
} finally {
  child.kill("SIGTERM");
  await sleep(500);
  await new Promise(resolve => origin.close(resolve));
  await rm(home, { recursive: true, force: true });
}
