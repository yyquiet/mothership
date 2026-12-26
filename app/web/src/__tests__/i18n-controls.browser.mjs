// Run after build:web. Check controls whose browser-native equivalents ignore the console language.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { failure, success } from "./api-fixture.ts";

const execute = promisify(execFile);
const session = "controls-i18n-" + crypto.randomUUID();
const browser = async (...args) => (await execute("agent-browser", ["--session", session, "--init-script", resolve(import.meta.dir, "chinese-browser.js"), ...args], { timeout: 30000 })).stdout.trim();
const evaluate = async expression => JSON.parse(await browser("--json", "eval", expression)).data.result;
const wait = expression => browser("wait", "--fn", expression);
const see = text => wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
const ready = () => wait("!document.querySelector('[class*=slide-up-enter], [class*=slide-down-enter], .ant-drawer-content-wrapper[class*=enter]')");
async function clickButton(name) {
  await ready();
  await browser("find", "role", "button", "click", "--name", name, "--exact");
}

const permissions = { "usage.read": "all", "workspace.read": "all", "workspace.options": "all", "workspace.update": "all", "extension.manage": "all" };
const actor = { userId: "admin", name: "Ada", email: "ada@example.test", permissions, platformRoles: [] };
const report = { from: "2025-01-01", to: "2025-01-31", updatedAt: "2025-01-31", accounts: [], organizations: [], models: [],
  totals: { requests: 0, spend: 0, inputTokens: 0, outputTokens: 0, pending: 0 } };
const workspace = { id: "one", memberId: "member", member: { ...actor, id: "member", active: true }, actions: { edit: true },
  state: "stopped", expiresAt: new Date(Date.now() + 86400000).toISOString(), poolId: "pool", image: "test", cpu: 1, memoryMb: 1024, diskGb: 10 };
const queries = [], patches = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname, searchParams } = new URL(request.url);
  switch (pathname) {
    case "/health": return Response.json({});
    case "/api/console-extensions/appearance": return success(null);
    case "/api/me": return success(actor);
    case "/api/account-sessions": return success([{ ...actor, id: actor.userId }]);
    case "/api/organizations": return success([{ id: "org", name: "Team", memberId: "member", active: true, permissions }]);
    case "/api/console-extensions/catalog": return success([]);
    case "/api/console-extensions/directory-status": return success({ hasDirectory: true });
    case "/api/enterprise-directories": return success([{ id: "directory", name: "Team", active: true, available: true, resources: [], revision: 1 }]);
    case "/api/model-gateway/usage":
    case "/api/model-gateway/mine":
      queries.push(Object.fromEntries(searchParams));
      return success(pathname.endsWith("/mine") ? { report, quota: { budget: 100, used: 5, remaining: 95, resetCount: 1, nextResetAt: "2025-02-01" } } : report);
    case "/api/organizations/org/workspace-options": return success({ pools: [{ id: "pool", name: "Pool", availableNodeCount: 1,
      mode: "count", defaultLeaseSeconds: 86400, maxLeaseSeconds: 604800 }], images: ["test"] });
    case "/api/organizations/org/sandboxes": return success([workspace]);
    case "/api/organizations/org/sandboxes/one": patches.push(await request.json()); return success(workspace);
  }
  if (pathname.startsWith("/api/")) return failure(404, "NOT_FOUND", "Unexpected API path");
  return new Response(Bun.file(resolve("app/web/dist", pathname.startsWith("/assets/") ? pathname.slice(1) : "index.html")));
} });

async function language(code) {
  // Simulate a second tab without blurring the calendar. i18n.browser.mjs covers real tabs.
  await browser("eval", `localStorage.setItem("mothership:language", "${code}");
    window.dispatchEvent(new StorageEvent("storage", { key: "mothership:language", newValue: "${code}" }))`);
  await wait(`document.documentElement.lang === "${code}"`);
}
async function customRange(path) {
  await browser("open", server.url.origin + path);
  await browser("wait", "#gateway-report-period");
  await browser("click", "#gateway-report-period");
  await browser("press", "ArrowDown");
  await browser("press", "Enter");
  await browser("wait", "#gateway-report-from");
  await ready();
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.gateway-filters .ant-picker input')].map(el=>el.placeholder)"), ["Select date", "Select date"]);
}
async function checkPopup(footer, weekday) {
  await see(footer);
  await wait("document.querySelector('.ms-calendar-popup .ant-picker-panel')?.getBoundingClientRect().left >= 0");
  await wait("getComputedStyle(document.querySelector('.ms-calendar-popup')).opacity === '1'");
  const panel = await evaluate(`(() => {
    const popup = document.querySelector(".ms-calendar-popup");
    const { left, right } = popup.getBoundingClientRect();
    const time = popup.querySelector(".ant-picker-time-panel .ant-picker-content");
    return { fits: left >= 0 && right <= innerWidth + 1, weekday: popup.querySelector("th").innerText,
      separate: !time || time.getBoundingClientRect().bottom <= popup.querySelector(".ant-picker-footer").getBoundingClientRect().top + 1 };
  })()`);
  assert.deepEqual(panel, { fits: true, weekday, separate: true });
}
async function enterDate(selector, value) {
  await browser("click", selector);
  await browser("fill", selector, value);
  await browser("press", "Enter");
  await browser("press", "Escape");
}
async function editWorkspace() {
  // Background tabs pause the drawer's entrance animation in Chromium.
  if (await evaluate("document.hidden")) await browser("tab", "t1");
  await browser("click", ".ms-resource-row-button");
  await browser("wait", "dialog[open] .ms-resource-inspector");
  await clickButton("Edit");
  await browser("wait", "#expiresAt");
  await wait("document.querySelector('#expiresAt').getBoundingClientRect().right < innerWidth");
  await browser("eval", "document.querySelector('#expiresAt').scrollIntoView({block:'center',behavior:'instant'})");
}
try {
  await browser("set", "viewport", "1440", "900");
  await browser("set", "media", "dark", "reduced-motion");
  await browser("open", server.url.origin + "/health");
  await browser("eval", "localStorage.setItem('mothership:language','en-US')");
  await customRange("/model-usage");
  await wait('document.querySelector(".gateway-quota-metrics dt")?.textContent === "Used"');
  const apply = ".gateway-filters button[type=submit]:not(.ant-btn-loading)";
  await browser("wait", apply);
  await browser("click", apply);
  await see("Choose valid start and end dates.");
  await browser("click", "#gateway-report-from");
  await checkPopup("Today", "Su");
  await language("zh-CN");
  await see("请选择有效的开始日期和结束日期。");
  assert.equal(await evaluate('document.querySelector(".gateway-quota-metrics dt").textContent'), "额度已用");
  await checkPopup("今天", "一");
  assert.equal(await evaluate("document.querySelector('#gateway-report-to').placeholder"), "请选择日期");
  await browser("press", "Escape");
  await language("en-US");
  await enterDate("#gateway-report-from", "01/02/2025");
  await enterDate("#gateway-report-to", "01/03/2025");
  await language("zh-CN");
  const values = "[...document.querySelectorAll('.gateway-filters .ant-picker input')].map(el=>el.value)";
  assert.deepEqual(await evaluate(values), ["2025/01/02", "2025/01/03"]);
  await language("en-US");
  assert.deepEqual(await evaluate(values), ["01/02/2025", "01/03/2025"]);
  assert(!queries.some(q => q.period === "custom"));
  await browser("click", apply);
  await see("01/02/2025 to 01/03/2025");
  assert.deepEqual(queries.at(-1), { period: "custom", from: "2025-01-02", to: "2025-01-03" });

  await browser("close");
  await browser("set", "viewport", "375", "812");
  await browser("open", server.url.origin + "/health");
  await browser("eval", "localStorage.setItem('mothership:language','en-US')");
  await browser("set", "media", "light", "reduced-motion");
  await customRange("/models");
  await browser("click", "#gateway-report-to");
  await checkPopup("Today", "Su");
  await browser("press", "Escape");
  await browser("open", server.url.origin + "/");
  await browser("wait", ".ms-resource-row-button");
  await editWorkspace();
  await browser("click", "#expiresAt");
  await checkPopup("Now", "Su");
  const expiry = await browser("get", "value", "#expiresAt");
  await language("zh-CN");
  await checkPopup("此刻", "一");
  await language("en-US");
  assert.equal(await browser("get", "value", "#expiresAt"), expiry);
  await browser("press", "Escape");
  await clickButton("Save settings");
  await wait("!document.querySelector('.ant-drawer')");
  assert.deepEqual(patches, [{}]);

  await editWorkspace();
  const next = await evaluate(`(() => {
    const d = new Date(Date.now() + 2 * 86400000);
    d.setHours(12, 34, 56, 0);
    return { text: d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }) + ' 12:34:56', iso: d.toISOString() };
  })()`);
  await enterDate("#expiresAt", next.text);
  assert.equal(patches.length, 1);
  await clickButton("Save settings");
  await wait("!document.querySelector('.ant-drawer')");
  assert.deepEqual(patches[1], { expiresAt: next.iso });

  await browser("open", server.url.origin + "/enterprise-directories");
  await see("Import snapshot");
  await clickButton("Import snapshot");
  await see("Choose file");
  await browser("eval", `(() => {
    const input = document.querySelector("#directory-file"), data = new DataTransfer();
    data.items.add(new File(["{}"], "team.json"));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await see("team.json");
  await wait("document.querySelector('.ant-drawer textarea:not(:disabled)')?.value === '{}'");
  await language("zh-CN");
  await see("选择文件");
  assert.equal(await evaluate("document.querySelector('.ant-drawer textarea').value"), "{}");
  assert(await evaluate("document.querySelector('#directory-file').hidden"));
  console.log("PASS usage dates, workspace expiry, directory file selection and live language changes");
} catch (error) {
  console.error(await evaluate("({visibility:document.visibilityState,expiry:document.querySelector('#expiresAt')?.getBoundingClientRect().toJSON(),width:innerWidth})"));
  console.error((await browser("snapshot")).slice(-1500));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
