// Run after build:web. Same application, data and permissions across both themes.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { entries } from "../business-navigation.ts";
import { sampleApi } from "../design/sample-api.ts";
import { success, failure } from "./api-fixture.ts";
import { illustrated, standard } from "./theme-fixture.ts";

const run = promisify(execFile);
const session = "ms-pages-" + crypto.randomUUID();
const browser = async (...args) => (await run("agent-browser", ["--session", session, ...args], { timeout: 30000 })).stdout;
const evaluate = async script => JSON.parse(await browser("--json", "eval", script)).data.result;
const screenshots = process.env.CONSOLE_SCREENSHOTS;
if (screenshots) await mkdir(screenshots, { recursive: true });
const permissions = Object.fromEntries(Object.values(entries).flatMap(entry => entry.actions.map(action => [action, "all"])));
permissions["workspace.start"] = permissions["workspace.open"] = "all";
const actor = { userId: "owner", name: "Nova", email: "nova@example.test", platformRoles: [], permissions };
const org = { id: "org", memberId: "member", name: "Research", active: true, permissions, role: "admin" };
const member = { ...actor, id: org.memberId, active: true, role: org.role };
const workspace = { id: "one", memberId: member.id, member, actions: {}, image: "runtime", cpu: 1, diskGb: 10, memoryMb: 2048, state: "stopped" };
const report = { from: "2026-01-01", to: "2026-01-31", updatedAt: "2026-01-31", accounts: [], organizations: [], models: [], extensions: [],
  totals: { requests: 0, spend: 0, inputTokens: 0, outputTokens: 0, pending: 0 } };
const api = sampleApi("ready");
const data = {
  "/api/me": actor, "/api/account-sessions": [{ ...actor, id: actor.userId }], "/api/organizations": [org],
  "/api/organizations/org/members": [member], "/api/organizations/org/sandboxes": [workspace], "/api/organizations/org/sandboxes/mine": workspace,
  "/api/users": [{ ...actor, id: actor.userId, active: true, organizations: [org] }],
  "/api/knowledge/service": { configured: true, state: "ready" }, "/api/knowledge": [],
  "/api/scheduler/status": { enabled: true }, "/api/scheduler/tasks": { tasks: [], unavailable: [], failed: 0, success: 0 },
  "/api/console-extensions/appearance": null, "/api/console-extensions/directory-status": { hasDirectory: true },
  "/api/console-extensions/catalog": [{ id: "install", key: "acme", generation: "one", digest: "one", operations: [], slots: [],
    pages: [{ key: "settings", title: "Settings" }, { key: "query", title: "Search" }] }],
  "/api/extension-resource-types": ["template", "report"].map(key => ({ key, title: key, type: "acme." + key,
    installationId: "install", generation: "one", protocol: 1, fields: {}, inputs: {}, tool: "read", description: "Example" })),
  "/api/enterprise-directories": [{ id: "acme", name: "Acme", active: true, available: true, resources: [], revision: 4 }],
  "/api/console-extensions": { items: [], builtins: [], safe: false, storage: true, serviceRevision: 0, contractVersion: "2.2.0",
    restart: { pending: false, mode: "manual", bootId: "one", snapshot: "test" } },
  "/api/model-gateway/mine": { report, quota: { budget: 100, used: 5, remaining: 95, resetCount: 1, nextResetAt: "2026-02-01" } },
  "/api/model-gateway/quotas": { settings: { defaultBudget: 0 }, accounts: [], organizations: [] },
  "/api/model-gateway/usage": report,
};
const calls = [], writes = [];
let theme = null;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/")) {
    calls.push(pathname);
    if (request.method !== "GET") { writes.push(pathname); return failure(403, "PERMISSION_DENIED", "Denied"); }
    if (pathname === "/api/console-extensions/theme") return success({ choices: [], selectedKey: null, defaultKey: theme ? "orbital" : null, theme });
    return success(Object.hasOwn(data, pathname) ? data[pathname] : await api(pathname));
  }
  return new Response(Bun.file(resolve("app/web/dist", pathname.startsWith("/assets/") ? pathname.slice(1) : "index.html")));
} });

const errors = [];
try {
  await browser("set", "media", "light", "reduced-motion");
  for (const width of [1440, 390, 320]) {
    await browser("set", "viewport", String(width), "900");
    for (const route of Object.keys(entries)) {
      if (width === 320 && route !== "/model-usage") continue;
      if (process.env.CONSOLE_ROUTE && process.env.CONSOLE_ROUTE !== route) continue;
      calls.length = 0;
      theme = null;
      await browser("open", server.url.origin + route);
      const result = await evaluate(`(async () => {
        for (let i=0; i<45 && !document.querySelector("main.content")?.innerText.trim(); i++) await new Promise(r => setTimeout(r, 100));
        return document.querySelector("main.content")?.innerText.slice(0, 120) ?? document.body.innerText.slice(0, 120);
      })()`);
      if (!result) { errors.push({ route, width, reason: "empty page" }); continue; }
      await Bun.sleep(300);
      const before = calls.length;
      const entryPoints = new Map();
      for (theme of [null, illustrated]) {
        if (theme) await evaluate('window.dispatchEvent(new Event("mothership:appearance-change"))');
        for (const [language, mode] of [["zh-CN", "light"], ["en-US", "dark"], ["en-US", "light"], ["zh-CN", "dark"]]) {
          const state = await evaluate(`(async () => {
            for (const [key, value] of [["mothership:language", "${language}"], ["mothership:appearance", "${mode}"]]) {
              localStorage.setItem(key, value);
              window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
            }
            const root = document.documentElement;
            const applied = () => root.dataset.msTheme === "${mode}" && root.lang === "${language}" &&
              getComputedStyle(root).getPropertyValue("--ms-brand").trim() === "${(theme ?? standard)[mode].brand}";
            for (let i=0; i<30 && !applied(); i++) await new Promise(r => setTimeout(r, 50));
            await document.fonts.ready;
            await new Promise(r => setTimeout(r, 100));
            const main = document.querySelector("main.content");
            const amounts = [...main.querySelectorAll(".gateway-quota-metrics dd")];
            const split = amounts.some(node => node.offsetHeight > parseFloat(getComputedStyle(node).lineHeight) + 1 || node.scrollWidth > node.clientWidth + 1);
            const missingOrg = location.pathname === "/workbench" &&
              !main.querySelector(".workbench-card-subtitle")?.textContent.includes("Research");
            const extraGateway = location.pathname === "/workbench" && !!main.querySelector('a[href="/models"]');
            const actions = [...document.querySelectorAll('main.content button, main.content a, .sidebar-navigation [role=menuitem], header button')]
              .filter(el => el.getClientRects().length && !el.closest('[aria-hidden="true"]'))
              .map(el => [el.getAttribute("aria-label") ?? el.textContent.trim(), el.getAttribute("href"), el.disabled, el.classList.contains("ant-btn-primary")]);
            return { actions, split, missingOrg, extraGateway, applied: applied(), route: location.pathname, overflow: root.scrollWidth - innerWidth,
              content: main?.innerText.trim().slice(0, 64), error: main?.querySelector(".ant-alert-error")?.innerText };
          })()`);
          const label = [route.slice(1) || "workspaces", width, theme ? "orbital" : "forest", language, mode].join("-");
          const key = language + mode;
          if (theme) assert.deepEqual(state.actions, entryPoints.get(key), label + " changed actions");
          else entryPoints.set(key, state.actions);
          if (state.split || state.missingOrg || state.extraGateway || !state.applied || state.route !== route || !state.content || state.error || state.overflow > 1) errors.push({ label, ...state });
          if (screenshots && width !== 320 && language === (width === 390 ? "en-US" : "zh-CN") && mode === (width === 390 ? "dark" : "light"))
            await browser("screenshot", resolve(screenshots, label + ".png"));
        }
      }
      const extra = calls.slice(before).filter(path => !["/api/console-extensions/theme", "/api/console-extensions/appearance"].includes(path));
      if (extra.length) errors.push({ route, width, extra });
      console.log(route, width, errors.length, result.split("\n")[0]);
    }
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log("PASS built-in routes, desktop and phone, both themes, languages and modes, no additional business requests");
} finally {
  await browser("close");
  server.stop(true);
}
