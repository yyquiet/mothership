// Run after build:web. All model writes stay in this in-memory catalog.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { illustrated as visualTheme } from "./theme-fixture.ts";
import { sampleApi } from "../design/sample-api.ts";
import { success, failure } from "./api-fixture.ts";

const run = promisify(execFile);
const session = "ms-gateway-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
const evaluate = async expression => JSON.parse((await browser("--json", "eval", expression)).stdout).data.result;
const wait = expression => browser("wait", "--fn", expression);
const click = selector => browser("click", selector);
const actor = { userId: "manager", name: "Ada", email: "ada@example.test", platformRoles: [],
  permissions: { "model.read": "all", "model.create": "all", "budget.read": "all", "usage.read": "all" } };
const models = "/api/model-gateway/models";
const catalog = await sampleApi("ready")(models);
const decisions = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 60, async fetch(request) {
  const path = new URL(request.url).pathname;
  switch (path) {
    case "/api/me": return success(actor);
    case "/api/account-sessions": return success([{ ...actor, id: actor.userId }]);
    case "/api/organizations":
    case "/api/console-extensions/catalog":
    case "/api/model-gateway/extension-quotas": return success([]);
    case "/api/console-extensions/appearance": return success(null);
    case "/api/console-extensions/theme": return success({ choices: [], selectedKey: null, defaultKey: "illustrated", theme: visualTheme });
    case "/api/model-gateway/quotas": return success({ settings: { defaultBudget: 0 }, accounts: [], organizations: [] });
    case "/api/model-gateway/usage": return success({ from: "2026-01-01", to: "2026-01-31", accounts: [], organizations: [], models: [], extensions: [],
      totals: { requests: 0, spend: 0, inputTokens: 0, outputTokens: 0, pending: 0 }, updatedAt: "2026-01-01" });
    case models + "/example-0/test":
    case models + "/example-0/enable":
      decisions.push({ path, method: request.method, body: await request.text() });
      return success(path.endsWith("/test") ? catalog.models[0].testResult : catalog.models[0]);
    case models: {
      if (request.method === "GET") {
        return success(catalog);
      }
      if (request.method !== "POST") return failure(405, "METHOD_NOT_ALLOWED", "Unexpected method");
      const { name, alias, config } = await request.json();
      const created = { ...catalog.models[1], id: "new-model", name, alias, config };
      catalog.models.push(created);
      return success(created, { status: 201 });
    }
  }
  if (path.startsWith("/api/")) return failure(404, "NOT_FOUND", "Unexpected path");
  return new Response(Bun.file(resolve("app/web/dist", path.startsWith("/assets/") ? path.slice(1) : "index.html")));
} });

const connect = ".model-gateway-actions .ant-btn-primary";
const geometry = () => evaluate(`['.ms-page-heading', '.ms-page-heading h2', '.ms-page-heading .ant-typography-secondary', '${connect}']
  .map(s => document.querySelector(s).getBoundingClientRect().toJSON())`);
async function openDrawer() {
  await click(connect);
  await wait('document.querySelector(".ant-drawer-open .ant-drawer-footer") && !document.getAnimations().some(a => a.playState === "running")');
}
async function view(index) {
  await click(`.model-views label:nth-of-type(${index})`);
  await wait(`document.querySelectorAll(".model-views input")[${index - 1}].checked`);
}
try {
  await browser("set", "media", "dark", "reduced-motion");
  await browser("set", "viewport", "1440", "900");
  await browser("open", server.url.origin + "/models");
  await browser("wait", ".model-views");
  await browser("wait", ".ms-resource-row-button");
  assert(await evaluate(`[".sidebar-navigation .ms-emblem", ".header-scope .ms-emblem"].every(selector => {
    const mask = document.querySelector(selector + " .ms-icon-mask");
    return mask && mask.offsetWidth > 0 && mask.offsetHeight > 0 && getComputedStyle(mask).maskImage.includes("data:image/");
  })`), "use package masks in navigation and account scope");
  const sidebarText = () => evaluate('document.querySelector(".shell-sidebar .sidebar-navigation").innerText');
  assert((await sidebarText()).includes("模型网关") && !(await sidebarText()).includes("我的工作台"), "grouped manage mode hides work items");
  await click(".sidebar-mode-footer .ant-segmented-item:first-child");
  await wait('location.pathname === "/workbench"');
  await wait('document.querySelector(".shell-sidebar .sidebar-navigation").innerText.includes("我的工作台")');
  assert(!(await sidebarText()).includes("模型网关"), "grouped work mode hides management items");
  await click(".sidebar-mode-footer .ant-segmented-item:last-child");
  await wait('location.pathname === "/models"');
  await browser("wait", ".ms-resource-row-button");
  assert((await sidebarText()).includes("模型网关") && !(await sidebarText()).includes("我的工作台"), "returning to manage mode restores management menu");
  if (process.env.GATEWAY_SCREENSHOT) await browser("screenshot", process.env.GATEWAY_SCREENSHOT);
  await click(".ms-resource-browser .ant-pagination-item-2 a");
  await click(".ms-resource-row:nth-child(2) button");
  await evaluate('document.querySelector(".ms-page-heading").scrollIntoView()');
  const desktop = await geometry();
  assert(desktop[3].width > 0);
  await view(2);
  await browser("fill", ".gateway-search input", "Ada");
  for (const index of [3, 4, 1]) {
    await view(index);
    assert.deepEqual(await geometry(), desktop);
  }
  assert.equal(await evaluate('document.querySelector(".ms-resource-inspector-title").innerText'), "Artemis");
  await browser("fill", ".model-access-filters .ant-input", "Odyssey");
  await view(2);
  assert.equal(await evaluate('document.querySelector(".gateway-search input").value'), "Ada");
  await openDrawer();
  await click(".ant-drawer-open .ant-drawer-footer button:first-child");
  await wait('!document.querySelector(".ant-drawer-open") && !document.getAnimations().some(a => a.playState === "running")');
  assert.equal(await evaluate('document.querySelectorAll(".model-views input")[1].checked'), true);
  await view(1);
  assert.equal(await evaluate('document.querySelector(".model-access-filters .ant-input").value'), "Odyssey");
  await view(3);
  await openDrawer();
  for (const [id, value] of Object.entries({ name: "New candidate", alias: "example", config_baseURL: "https://example.test",
    apiKey: "example", config_model: "fixture", config_inputCostPerMillion: "1", config_outputCostPerMillion: "2" })) {
    await browser("fill", ".ant-drawer-open #" + id, value);
  }
  for (const [language, label] of [["en-US", "API Base URL"], ["zh-CN", "API 基础地址"]]) {
    await evaluate('localStorage.setItem("mothership:language", "' + language + '"); window.dispatchEvent(new StorageEvent("storage", {key: "mothership:language"}))');
    await wait('document.querySelector("label[for=config_baseURL]")?.innerText.includes("' + label + '")');
    assert.equal(await evaluate('document.querySelector("#config_baseURL").value'), "https://example.test");
  }
  await click(".ant-drawer-open .ant-drawer-footer .ant-btn-primary");
  await wait('document.querySelector(".ms-resource-inspector-title")?.innerText === "New candidate"');
  assert.equal(await evaluate('document.querySelector(".model-views input").checked'), true);
  assert.equal(await evaluate('document.querySelector(".ant-pagination-item-active").innerText'), "2");
  assert.equal(catalog.models.length, 13);
  await browser("set", "viewport", "390", "844");
  await browser("wait", ".model-view-menu");
  const mobile = await geometry();
  await click(".model-view-menu");
  // Ant's prepare phase can accept pointerdown before the slide moves the item away from pointerup.
  const quota = '.ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) .ant-dropdown-menu-item[data-menu-id$="-quotas"]';
  await browser("wait", quota);
  await click(quota);
  await wait('document.querySelector(".model-view-menu").innerText.includes("个人配额")');
  assert.deepEqual(await geometry(), mobile);
  assert.equal(await evaluate('document.querySelector(".gateway-search input").value'), "Ada");
  assert(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
  actor.permissions = { "model.read": "all", "model.test": "all", "model.enable": "all" };
  for (const [action, label, width] of [["test", "测试连接", 390], ["enable", "启用候选版本", 1440]]) {
    catalog.models[0].revision = 2;
    await browser("set", "viewport", String(width), "844");
    await browser("reload");
    await browser("wait", ".ms-resource-row-button");
    if (width === 390) await click(".ms-resource-row:first-child .ms-resource-row-button");
    const button = `[...document.querySelectorAll(".ms-resource-inspector button")].find(b => b.textContent.includes("${label}"))`;
    await wait(`!!${button}`);
    await evaluate(`${button}.click()`);
    await wait('document.querySelector(".ant-modal-body")?.innerText.includes("v2")');
    await browser("wait", ".ant-modal:not([class*=zoom]) .ant-modal-footer .ant-btn-primary:enabled");
    await click(".ant-modal-footer .ant-btn-primary");
    await wait('!document.querySelector(".ant-modal")');
    assert.deepEqual(decisions.splice(0), [{ path: `${models}/example-0/${action}`, method: "POST", body: "" }]);
  }
  await browser("set", "viewport", "390", "844");
  actor.permissions = { "budget.read": "all" };
  await browser("reload");
  await browser("wait", ".model-view-menu");
  assert.equal(await evaluate('document.querySelectorAll(".model-gateway-actions .ant-btn-primary").length'), 0);
  await click(".model-view-menu");
  await browser("wait", ".ant-dropdown-menu-item");
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".ant-dropdown-menu-item")].map(item => item.innerText)'), ["个人配额", "扩展预算"]);
  console.log("PASS bodyless single test and activation requests, gateway switcher, retained filters and page, cancel, creation, mobile menu and restricted views");
} finally {
  await browser("close");
  server.stop(true);
}
