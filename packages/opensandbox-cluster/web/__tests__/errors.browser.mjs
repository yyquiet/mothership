// Run with Bun after build:web. Only the ephemeral SQLite database is writable. All node requests are simulated.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createAppWithDatabase } from "../../src/app";
import { loadConfig } from "../../src/config";
import { createDatabase } from "../../src/db/client";
import { migrateConnection } from "../../src/db/migrate";
import { opensandboxServer } from "../../src/db/schema";
import { createSecretBox } from "../../src/security/secret-box";
import { PoolService } from "../../src/services/pool-service";
import { ServerService } from "../../src/services/server-service";

const run = promisify(execFile);
const session = "cluster-errors-" + crypto.randomUUID();
const browser = async (...args) =>
  (await run("agent-browser", ["--session", session, ...args], { timeout: 35000 })).stdout.trim();
const evaluate = async (expr) => JSON.parse(await browser("--json", "eval", expr)).data.result;
const wait = (expr) => browser("wait", "--fn", expr);
const see = (text) => wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
const choose = async (language, modal = false) => {
  await browser(
    "select",
    modal ? "[role=dialog] select:first-child[aria-label]" : "body select[aria-label]:first-of-type",
    language,
  );
  await wait(`document.documentElement.lang==="${language}"`);
};
const clickText = async (text) => {
  const expr = `[...document.querySelectorAll("button")].find(b=>b.textContent===${JSON.stringify(text)})`;
  await wait(`!!${expr}`);
  await evaluate(expr + ".click()");
};
const submit = async () => {
  await evaluate("document.querySelector('button[type=submit]').scrollIntoView({block:'center'})");
  await browser("click", "button[type=submit]");
};
const fits = async () => {
  const widths = await evaluate(
    `[document.documentElement,...document.querySelectorAll('[role=dialog], [role=alert]')].map(el=>[el.clientWidth,el.scrollWidth])`,
  );
  for (const [available, actual] of widths) assert(actual <= available + 1, JSON.stringify(widths));
};
const config = loadConfig({
  CLUSTER_SERVICE_API_KEY: "browser-test",
  SERVER_API_KEY_ENCRYPTION_KEY: "0".repeat(32),
  FRP_TOKEN: "fixture",
  FRP_PUBLIC_ADDRESS: "localhost",
});
const { db, sqlite } = createDatabase(":memory:");
migrateConnection(db, sqlite);
const pools = new PoolService(db);
pools.create({
  id: "p",
  name: "Fixture",
  scheduling_mode: "resources",
  default_lease_seconds: 60,
  max_lease_seconds: 3600,
});
const nodes = new ServerService(db, createSecretBox(config.serverApiKeyEncryptionKey));
nodes.create({
  id: "n",
  pool_id: "p",
  name: "Test node",
  base_url: "http://node.invalid",
  workspace_root: "/workspace",
  api_key: "fixture",
  cpu_capacity: 4,
  memory_capacity_mb: 4096,
  disk_capacity_gb: 50,
  gpu_capacity: 1,
});
db.update(opensandboxServer).set({ healthStatus: "healthy", lastError: "private-marker" }).run();
let attempts = 0;
const remote = Object.assign(
  async (_url, init) => {
    if (init?.method === "POST") {
      attempts++;
      if (attempts === 1)
        return Response.json({ code: "DOCKER::SANDBOX_IMAGE_PULL_FAILED", message: "private-marker" }, { status: 500 });
      throw new Error("private-marker");
    }
    return Response.json({ error: { code: "UNAUTHORIZED", message: "private-marker" } }, { status: 401 });
  },
  { preconnect: fetch.preconnect },
);
const app = createAppWithDatabase(config, db, sqlite, { fetch: remote, httpLog: { info() {}, error() {} } });
const calls = [];
let resume;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) calls.push([request.method, path]);
    if (path === "/api/v1/pools" && request.method === "POST")
      await new Promise((resolve) => {
        resume = resolve;
      });
    return app.fetch(request);
  },
});
try {
  await browser("open", server.url.href);
  await browser("set", "viewport", "1366", "900");
  await wait('!!document.querySelector("form")');
  await choose("zh-CN");
  await browser("fill", "input", "wrong");
  await submit();
  await see("密钥无效");
  await choose("en-US");
  await see("Cluster key is invalid");
  assert.equal(await evaluate("document.querySelector('input').value"), "wrong");
  await browser("fill", "input", "browser-test");
  await submit();
  await clickText("New pool");
  await browser("fill", "[role=dialog] label:nth-child(1) input", "p");
  await browser("fill", "[role=dialog] label:nth-child(2) input", "Draft name");
  await submit();
  await see("Working…");
  await choose("zh-CN", true);
  assert(resume);
  resume();
  await see("此 ID 已被使用");
  await evaluate("document.querySelector('[role=alert] summary').scrollIntoView({block:'center'})");
  await browser("click", "[role=alert] summary");
  const details = () => evaluate("document.querySelector('[role=alert] details[open] code')?.textContent");
  const trace = await details();
  assert.match(trace, /INVALID_REQUEST.*[a-f0-9-]{36}/);
  const before = calls.length;
  await choose("en-US", true);
  await see("This ID is in use");
  assert.equal(await details(), trace);
  assert.equal(await evaluate("document.querySelectorAll('[role=dialog] input')[1].value"), "Draft name");
  assert.equal(calls.length, before);
  await fits();
  await browser("tab", "new", server.url.href);
  await see("Resource pools");
  await choose("zh-CN");
  await browser("tab", "close");
  await see("此 ID 已被使用");
  assert.equal(await details(), trace);
  assert.equal(calls.filter(([m]) => m === "POST").length, 1);
  await clickText("取消");
  await browser("set", "viewport", "375", "812");
  await browser("click", "#tab-servers");
  await clickText("沙盒对账");
  await see("节点返回 HTTP 401");
  await choose("en-US", true);
  await see("The node returned HTTP 401");
  await fits();
  assert.equal(await evaluate('document.body.textContent.includes("private-marker")'), false);
  await browser("press", "Escape");
  await browser("click", "#tab-sandboxes");
  await see("Filter by pool");
  await browser("select", 'select[aria-label="Filter by pool"]', "p");
  await clickText("New sandbox");
  await browser("fill", "[role=dialog] input[placeholder='alpine:3.21']", "fixture:latest");
  await browser("fill", "textarea:last-of-type[aria-label='Environment variables']", "{private-marker");
  await submit();
  await see("Enter environment variables");
  assert.equal(attempts, 0);
  await browser("fill", "textarea[aria-label='Environment variables']", "{}");
  await submit();
  await see("Image pull failed");
  await evaluate("document.querySelector('[role=alert] summary').scrollIntoView({block:'center'})");
  await browser("click", "[role=alert] summary");
  await choose("zh-CN", true);
  await see("镜像拉取失败");
  assert.equal(await evaluate("document.querySelector('select[aria-label=筛选池]').value"), "p");
  assert.equal(await evaluate("location.search"), "?tab=sandboxes");
  assert.equal(await evaluate('document.body.textContent.includes("private-marker")'), false);
  await fits();
  assert.equal(attempts, 1);
  await submit();
  await see("创建结果尚未确认");
  await choose("en-US", true);
  await see("Creation is unconfirmed");
  await fits();
  assert.equal(await evaluate("document.querySelector('button[type=submit]').disabled"), true);
  await evaluate("document.querySelector('form').requestSubmit()");
  await see("Creation is unconfirmed");
  assert.equal(attempts, 2);
  assert.equal(calls.filter(([m, p]) => m === "POST" && p.endsWith("/sandboxes")).length, 2);
  await clickText("Cancel");
  await see("Unconfirmed");
  await browser("click", "#tab-servers");
  await clickText("Health check");
  await see("Health check failed");
  await evaluate("document.querySelector('[role=alert] summary').click()");
  const healthId = await details();
  assert.match(healthId, /^[a-f0-9-]{36}$/);
  await choose("zh-CN");
  await see("健康检查失败");
  assert.equal(await details(), healthId);
  assert.equal(calls.filter(([m, p]) => m === "POST" && p.endsWith("/health-check")).length, 1);
  await fits();
  console.log(
    "Desktop, mobile, cross-tab, pending request, errors, retained input, filters and no duplicate creation passed.",
  );
} catch (error) {
  console.error(await browser("snapshot", "-i").catch(() => ""), calls);
  throw error;
} finally {
  resume?.();
  await browser("close").catch(() => {});
  await server.stop(true);
  sqlite.close();
}
