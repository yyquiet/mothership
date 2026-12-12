import { success } from "./api-fixture.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const session = `account-api-${process.pid}`;
const bundle = await Bun.build({ entrypoints: [new URL("../api.ts", import.meta.url).pathname], target: "browser" });
assert.equal(bundle.success, true);
const source = await bundle.outputs[0].text();
let events = [];
const gates = new Map();
/** Coordinates live requests so lock ordering can be checked without timing-dependent sleeps. */
function gate(key) {
  if (!gates.has(key)) gates.set(key, { started: Promise.withResolvers(), released: Promise.withResolvers() });
  return gates.get(key);
}
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === "/client.js") return new Response(source, { headers: { "Content-Type": "text/javascript" } });
  if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
  if (url.pathname === "/") return new Response('<script type="module">import * as client from "/client.js"; window.client = client;</script>', {
    headers: { "Content-Type": "text/html", "Set-Cookie": "account=Alpha; Path=/; HttpOnly; SameSite=Lax" },
  });
  if (url.pathname === "/test/reset") { events = []; return new Response("ok", { headers: { "Set-Cookie": "account=Alpha; Path=/; HttpOnly" } }); }
  if (url.pathname === "/test/started") { await gate(url.searchParams.get("key")).started.promise; return new Response("ok"); }
  if (url.pathname === "/test/release") { gate(url.searchParams.get("key")).released.resolve(); return new Response("ok"); }
  if (url.pathname === "/test/state") return Response.json(events);
  const account = /(?:^|; )account=([^;]*)/.exec(request.headers.get("cookie") ?? "")?.[1];
  const changing = url.pathname.startsWith("/api/account-sessions/");
  const key = url.searchParams.get("hold");
  events.push(changing ? "activate-start" : `read-start:${key ?? "current"}`);
  if (key) { gate(key).started.resolve(); await gate(key).released.promise; }
  events.push(changing ? "activate-end" : `read-end:${key ?? "current"}`);
  return success({ account: changing ? "Beta" : account }, { headers: {
    "Set-Cookie": `account=${changing ? "Beta" : account}; Path=/; HttpOnly; SameSite=Lax`,
  } });
} });

async function browser(...args) {
  const { stdout } = await execute("agent-browser", ["--session", session, "--json", ...args], { timeout: 30_000 });
  const result = JSON.parse(stdout);
  assert.equal(result.success, true, result.error);
  return result.data;
}
const evaluate = async code => (await browser("eval", "-b", Buffer.from(code).toString("base64"))).result;

try {
  await browser("open", server.url.href);
  await browser("wait", "--fn", "Boolean(window.client)");
  const parallel = await evaluate(`(async () => {
    await fetch('/test/reset');
    const first = client.request('/api/me?hold=parallel-a');
    const second = client.request('/api/me?hold=parallel-b');
    await Promise.all(['parallel-a', 'parallel-b'].map(key => fetch('/test/started?key=' + key)));
    const during = await (await fetch('/test/state')).json();
    await Promise.all(['parallel-a', 'parallel-b'].map(key => fetch('/test/release?key=' + key)));
    await Promise.all([first, second]);
    return during;
  })()`);
  assert.deepEqual(parallel.sort(), ["read-start:parallel-a", "read-start:parallel-b"]);

  const switching = await evaluate(`(async () => {
    await fetch('/test/reset');
    const reading = client.request('/api/me?hold=renewal');
    await fetch('/test/started?key=renewal');
    let finished = false;
    const changing = client.request('/api/account-sessions/beta/activate', 'POST', {}).then(() => { finished = true; });
    while (!finished && !(await navigator.locks.query()).pending.some(lock => lock.mode === 'exclusive')) {
      await new Promise(requestAnimationFrame);
    }
    const during = await (await fetch('/test/state')).json();
    await fetch('/test/release?key=renewal');
    await Promise.all([reading, changing]);
    return { during, current: await client.request('/api/me') };
  })()`);
  assert.deepEqual(switching.during, ["read-start:renewal"]);
  assert.equal(switching.current.account, "Beta");

  const cancelled = await evaluate(`(async () => {
    await fetch('/test/reset');
    const controller = new AbortController();
    const reading = client.request('/api/me?hold=cancelled', 'GET', undefined, controller.signal).catch(error => error.name);
    await fetch('/test/started?key=cancelled');
    const changing = client.request('/api/account-sessions/beta/activate', 'POST', {});
    controller.abort();
    await changing;
    await fetch('/test/release?key=cancelled');
    return { cancelled: await reading, current: await client.request('/api/me') };
  })()`);
  assert.equal(cancelled.cancelled, "AbortError");
  assert.equal(cancelled.current.account, "Beta");
  console.log("3 browser account-request checks passed: parallel reads, renewal before switching, cancelled renewal.");
} finally {
  for (const value of gates.values()) value.released.resolve();
  await browser("close").catch(() => {});
  server.stop(true);
}
