import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { unpack } from "@mothership/console-sdk";
import { buildExtension } from "@mothership/console-sdk/build";
import { standard, illustrated } from "./theme-fixture.ts";
import { success, failure } from "./api-fixture.ts";

const run = promisify(execFile);
const session = "ms-nav-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 20000 });
const evaluate = async code => JSON.parse((await browser("--json", "eval", code)).stdout).data.result;
const wait = code => browser("wait", "--fn", code);
const waitText = text => browser("wait", "--text", text);
const viewport = width => browser("set", "viewport", String(width), "844");
const switchLanguage = language => browser("eval", `localStorage.setItem("mothership:language", "${language}");
  window.dispatchEvent(new StorageEvent("storage", { key: "mothership:language", newValue: "${language}" }))`);
async function fits() {
  // Background tabs may suspend animation frames while the responsive shell reflows.
  const measure = () => evaluate("({ width: innerWidth, scroll: document.documentElement.scrollWidth })");
  let size = await measure();
  if (size.scroll > size.width) {
    await browser("wait", "350");
    size = await measure();
  }
  assert(size.scroll <= size.width, `page width ${size.scroll} exceeds viewport ${size.width}`);
}
// 入场准备帧已有完整尺寸但动画尚未开始，不能只看文字或 getAnimations()。
async function clickAction(title) {
  const selector = `.ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) .extension-action-label[title="${title}"]`;
  await browser("tab", "t1");
  await wait(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    if (!target) return false;
    const { x, y, width, height } = target.getBoundingClientRect();
    return target.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })()`);
  await browser("click", selector);
}
const actor = { userId: crypto.randomUUID(), email: "admin@sample.test", name: "测试账号", platformRoles: [],
  permissions: { "extension.read": "all", "extension.manage": "all", "extensionResource.read": "all" } };
const example = async key => unpack(await buildExtension("examples/console-extensions/" + key)).manifest;
const navigation = await example("navigation");
const shortcuts = { ...navigation, id: "tools", generation: "two", digest: "tools", operations: [],
  pages: navigation.pages.filter(page => page.access === "authenticated") };
const library = { id: "library", name: "测试知识库", upstreamStatus: "ready", enabled: true,
  organizationIds: [], userIds: [], versions: [], source: null };
const langfuse = { ...await example("langfuse"),
  id: "langfuse", generation: "one", digest: "legacy" };
// 故意与旧包同键，验证跨包排序、同名页面隔离和挂载上下文。
const inspector = { id: "inspector", key: "inspector", generation: "one", digest: "new", operations: [],
  pages: [{ key: "observability", title: "独立页面" }],
  slots: [{ at: "knowledge.detail.tabs", key: "observability", title: "诊断", icon: "ReadOutlined", order: 0 }] };
const item = { id: "install", generation: "one", key: "acme", digest: "sha", slots: [], configScopes: ["platform"],
  operations: [{ key: "progress", method: "POST", stream: true }, { key: "status", method: "GET" }, { key: "reset", method: "PUT" }],
  groups: [{ key: "observability", title: "可观测性", order: 300, icon: "LineChartOutlined" }],
  pages: [{ key: "settings", title: "日志查询", group: "observability" },
    { key: "audit", title: "审计日志", group: null }, { key: "custom", title: "替换页", resourceType: "acme.report" }] };
const report = { key: "report", title: "报表模板", installationId: item.id, generation: item.generation, pageKey: "custom",
  type: "acme.report", protocol: 1, fields: {}, inputs: {}, tool: "readReport", description: "管理报表" };
const draft = { ...report, key: "draft", type: "acme.draft", title: "工作模板", pageKey: undefined };
let catalog = [item], types = [report, draft], fail = false, catalogDelay = 0;
const requests = [];
const saves = [];
const note = "a".repeat(8180);
let themePolicy = { revision: 0, allowedKeys: [], defaultKey: null };
let themePolicyRefreshGate;
const themePolicyConflictRefresh = Promise.withResolvers();
const themePolicyWrites = [];
let restarts = 0, unavailableUntil = 0, interruptedReads = 0;
let restartMode = "automatic", recoveryReads = 0;
let worker = "running";
let runtimeCleanup, stopped = false, cleanupAttempts = 0;
let removable, selectedTheme = null, impactReads = 0;
const disableAttempts = [];
let retries = 0;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  requests.push(path);
  if (path === "/api/extension-resources") {
    const query = new URL(request.url).searchParams;
    if (query.get("type") !== draft.type || query.get("generation") !== draft.generation || query.get("installationId") !== item.id) {
      return failure(403, "PERMISSION_DENIED", "资源登记不匹配");
    }
  }
  if (path === "/api/me" && Date.now() < unavailableUntil) {
    interruptedReads++;
    return failure(503, "INTERNAL", "控制层启动中");
  }
  if (path === "/api/me") return success(actor);
  if (path === "/api/knowledge/service") return success({ configured: true, state: "ready" });
  if (path === "/api/knowledge") return success([library]);
  if (path === "/api/knowledge/library") return success(library);
  if (path === "/api/v1/extensions/langfuse/assets/legacy") return new Response(Bun.file("examples/console-extensions/langfuse/web.mjs"),
    { headers: { "Content-Type": "text/javascript" } });
  if (path === "/api/v1/extensions/langfuse/operations/status") return success({ project: "演示项目", configured: true, revision: 1 });
  if (path === "/api/v1/extensions/inspector/assets/new") return new Response(`export function register({ React }) {
    return { pages: { observability: () => "独立页面内容" }, slots: { observability: props =>
      React.createElement("input", { "aria-label": "诊断对象", defaultValue: JSON.stringify(props) }) } };
  }`, { headers: { "Content-Type": "text/javascript" } });
  if (path === "/api/console-extensions/restart") {
    restarts++;
    recoveryReads = 2;
    unavailableUntil = Date.now() + 1500;
    return success({});
  }
  if (path === "/api/console-extensions/install/worker-retries" && request.method === "POST") {
    const { generation } = await request.json();
    if (generation !== item.generation) return failure(409, "CONFLICT", "运行代次已变化");
    if (++retries === 1) return failure(503, "EXTENSION_WORKER_UNAVAILABLE", "扩展进程不可用");
    worker = "running";
    return success({ id: item.id, generation });
  }
  if (path === "/api/console-extensions/install/cleanup-retries" && request.method === "POST") {
    assert.equal((await request.json()).revision, 1);
    if (++cleanupAttempts === 1) return failure(409, "EXTENSION_STATE_CHANGED", "Cleanup state changed. Refresh and retry.");
    runtimeCleanup = undefined;
    return success({ id: item.id, revision: 1, pending: false });
  }
  if (path === "/api/console-extensions/demo/uninstall" && request.method === "POST") {
    assert.equal((await request.json()).revision, removable.revision);
    const cleanupPending = removable.key === "demo-pending" && !removable.uninstalled;
    Object.assign(removable, { revision: removable.revision + 1, uninstalled: true, cleanupPending });
    return success({ id: removable.id, revision: removable.revision, cleanupPending,
      code: cleanupPending ? "EXTENSION_CLEANUP_FAILED" : undefined });
  }
  if (path === "/api/console-extensions") {
    if (themePolicyRefreshGate) {
      themePolicyConflictRefresh.resolve();
      await themePolicyRefreshGate.promise;
    }
    const health = recoveryReads > 0 ? "recovering" : worker;
    if (recoveryReads > 0) recoveryReads--;
    return success({
      items: removable ? [{ ...removable, themeImpact: undefined }] : [{ id: item.id, key: item.key, generation: stopped ? null : item.generation, runtimeCleanup,
        worker: stopped ? undefined : health, desired: stopped ? null : item.digest, running: item.digest,
        revision: 1, configRevision: 0, failure: null, uninstalled: false, cleanupPending: false, bindings: 0,
        history: [{ manifest: navigation, digest: item.digest, available: true }] }],
      builtins: [], storage: true, safe: false, serviceRevision: 0, serviceChanges: false, contractVersion: "2.0.0",
      restart: { pending: false, mode: restartMode, bootId: String(restarts), snapshot: "test" },
    });
  }
  if (path === "/api/console-extensions/demo-theme/selection" && request.method === "PUT") {
    disableAttempts.push(await request.json());
    selectedTheme = null;
    return failure(409, "EXTENSION_STATE_CHANGED", "Stale");
  }
  if (path === "/api/console-extensions/theme") {
    if (request.method === "PUT") {
      selectedTheme = (await request.json()).key;
      removable.themeImpact.selections = selectedTheme ? 1 : 0;
      return success(null);
    }
    const choices = removable?.key === "demo-theme" ? [{ key: removable.key, name: "Demo" }] : [];
    const theme = selectedTheme || themePolicy.revision === 3 ? illustrated : null;
    return success({ choices, defaultKey: null, selectedKey: selectedTheme, theme });
  }
  if (path === "/api/console-extensions/theme/theme-impact") {
    impactReads++;
    return success(removable.themeImpact);
  }
  if (path === "/api/console-extensions/theme/policy") {
    if (!actor.permissions["extension.manage"]) return failure(403, "PERMISSION_DENIED", "Denied");
    if (request.method === "PUT") {
      const next = await request.json();
      themePolicyWrites.push(next);
      if (next.revision !== themePolicy.revision) return failure(409, "EXTENSION_STATE_CHANGED", "Stale");
      themePolicy = { ...next, revision: next.revision + 1 };
      return success({ success: true });
    }
    if (themePolicyRefreshGate) {
      themePolicyConflictRefresh.resolve();
      await themePolicyRefreshGate.promise;
    }
    return success({ ...themePolicy, choices: [{ key: "builtin:forest", name: "Forest" }, { key: "forest", name: "Forest" }, { key: "other", name: "Forest" }] });
  }
  if (path === "/api/console-extensions/appearance") return success(null);
  if (path === "/api/console-extensions/catalog") {
    const result = success(catalog);
    if (catalogDelay) await Bun.sleep(catalogDelay);
    return result;
  }
  if (path === "/api/console-extensions/directory-status") return success({ hasDirectory: true });
  if (path === "/api/enterprise-directories") return success([{ id: "source", name: "测试来源", active: true, available: true,
    frozen: false, revision: 1, generation: "one", syncedAt: null, expiresAt: null, resources: [] }]);
  if (path === "/api/extension-resource-types") return fail ? failure(500, "INTERNAL", "读取失败") : success(types);
  if (path === "/api/v1/extensions/tools/assets/tools") return new Response(Bun.file("examples/console-extensions/navigation/web.mjs"),
    { headers: { "Content-Type": "text/javascript" } });
  if (path === "/api/v1/extensions/install/assets/next") return new Response('export function register() { return { pages: { custom: () => "升级后的报表" } } }',
    { headers: { "Content-Type": "text/javascript" } });
  if (path === "/api/v1/extensions/install/configurations/platform") {
    if (request.method === "PUT") {
      saves.push(await request.json());
      if (saves.length === 1)
        return failure(422, "EXTENSION_CONFIG_INVALID", "Invalid settings", { params: { location: "config.data" } });
      return success({ revision: 8 });
    }
    return success({ fields: { data: { type: "json", title: "参数", apply: "immediate", scope: "platform" } },
      values: { data: { note } }, revision: 7, configured: ["data"], pending: [] });
  }
  if (path === "/api/v1/extensions/install/operations/status" && request.method === "GET" && !request.body) return success({ ready: true });
  if (path === "/api/v1/extensions/install/operations/reset" && request.method === "PUT" && (await request.text()) === "{}")
    return success({ reset: true });
  if (path === "/api/v1/extensions/install/operations/progress/stream") {
    if (request.method !== "POST" || request.headers.get("X-Mothership-Generation") !== "one" || (await request.json()).query !== "日志")
      return failure(409, "CONFLICT", "流式操作上下文不匹配");
    return new Response('event: chunk\ndata: {"text":"查询"}\n\nevent: chunk\ndata: {"text":"成功"}\n\nevent: done\ndata: {}\n\n',
      { headers: { "Content-Type": "text/event-stream" } });
  }
  if (path === "/api/v1/extensions/install/assets/sha") return new Response(`export function register({React, api}) {
    function Settings() {
      const [result, set] = React.useState("日志内容");
      return React.createElement("button", { onClick: async () => {
        if (!(await api.call("status", {})).ready || !(await api.call("reset")).reset) return;
        for await (const part of api.stream("progress", {query:"日志"})) set(old => old + part.text);
        set(old => old + "，已完成");
      } }, result);
    }
    return { pages: { settings: Settings, audit: () => "审计内容", custom: () => "报表内容" } };
  }`, { headers: { "Content-Type": "text/javascript" } });
  if (path.startsWith("/api/")) return success([]);
  const file = Bun.file(resolve("app/web/dist", path.startsWith("/assets/") ? path.slice(1) : "index.html"));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
} });
const open = path => browser("open", server.url.origin + path);
const selected = title => wait(`document.querySelector(".shell-sidebar .ant-menu-item-selected")?.innerText.includes(${JSON.stringify(title)})`);
const clickPage = (title, scope = ".shell-sidebar") => browser("click", `${scope} .sidebar-navigation [title="${title}"]`);
try {
  await browser("set", "media", "light", "reduced-motion");
  actor.permissions["extension.uninstall"] = "all";
  removable = { id: "theme", key: "demo-theme", revision: 1, configRevision: 0, generation: "active", running: "demo", desired: "demo",
    uninstalled: false, cleanupPending: false, bindings: 0, themeImpact: null,
    history: [{ manifest: { ...navigation, theme: standard }, digest: "demo", available: true }] };
  await open("/console-extensions");
  await browser("wait", ".console-ext-ops .ant-switch:enabled");
  assert.equal(impactReads, 0, "status reads should not aggregate account preferences");
  await browser("click", ".console-ext-ops .ant-switch");
  await waitText("暂时无法核实主题使用情况");
  assert.equal(await evaluate('document.querySelector(".ant-modal-footer .ant-btn-primary").disabled'), true);
  await switchLanguage("en-US");
  await waitText("Theme usage is unavailable");
  await browser("press", "Escape");
  await wait('!document.querySelector(".ant-modal-mask")');
  removable.themeImpact = { revision: 4, isDefault: false, allowed: true, selections: 0 };
  // Chromium pauses dropdown entrance animations in a background tab.
  if (await evaluate("document.hidden")) await browser("tab", "t1");
  await wait('!document.getAnimations().some(a => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity)');
  await browser("click", ".ms-appearance-switcher");
  const choice = '.ant-dropdown:not(.ant-dropdown-hidden) [data-menu-id$="theme:demo-theme"]';
  await wait(`(() => {
    const el = document.querySelector('${choice}');
    const box = el?.getBoundingClientRect();
    return box?.width > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  })()`);
  const summaryReads = 'performance.getEntriesByType("resource").filter(e => e.name.endsWith("/api/console-extensions")).length';
  const beforeSelection = await evaluate(summaryReads);
  await browser("focus", choice);
  await browser("press", "Enter");
  await wait(`getComputedStyle(document.documentElement).getPropertyValue("--ms-brand").trim() === "${illustrated.light.brand}"`);
  assert.equal(await evaluate(summaryReads), beforeSelection);
  await browser("click", ".console-ext-ops .ant-switch");
  await waitText("Disabling removes this theme");
  await wait('document.querySelector(".ant-modal")?.innerText.includes("Accounts with this preference · 1")');
  await browser("wait", ".ant-modal:not([class*=zoom]) .ant-modal-footer .ant-btn-primary:enabled");
  removable.themeImpact.selections = 2;
  await browser("click", ".ant-modal-footer .ant-btn-primary");
  await waitText("The extension state has changed");
  await wait(`getComputedStyle(document.documentElement).getPropertyValue("--ms-brand").trim() === "${standard.light.brand}"`);
  assert.deepEqual(disableAttempts, [{ digest: null, revision: 1, configRevision: 0, themeRevision: 4, themeSelections: 1 }]);
  await wait('document.querySelector(".ant-modal-footer .ant-btn-primary").disabled');
  const beforeRefresh = await evaluate(summaryReads);
  await browser("press", "Escape");
  await wait('!document.querySelector(".ant-modal-mask")');
  await wait(`${summaryReads} > ${beforeRefresh}`);
  await browser("click", ".console-ext-ops .ant-switch");
  await wait('document.querySelector(".ant-modal")?.innerText.includes("Accounts with this preference · 2")');
  removable.themeImpact = null;
  await browser("tab", "t1");
  await wait('!document.hidden');
  await evaluate('window.dispatchEvent(new Event("visibilitychange"))');
  await wait('document.querySelector(".ant-modal")?.innerText.includes("Theme usage is unavailable")');
  assert(await evaluate('document.querySelector(".ant-modal-footer .ant-btn-primary").disabled && !document.querySelector(".ant-modal").innerText.includes("Disabling removes this theme")'));
  await browser("press", "Escape");
  await wait('!document.querySelector(".ant-modal-mask")');
  // A failed cold start has no live digest to undo to. Even a pending replacement must warn before revoking.
  for (const isDefault of [true, false]) {
    removable = { ...removable, running: null, generation: null,
      themeImpact: { revision: 5, isDefault, allowed: true, selections: 4 } };
    await open("/console-extensions");
    await wait(`document.body.innerText.includes("demo-theme") && document.querySelector(".console-ext-ops .ant-btn-link")?.getClientRects().length > 0`);
    await browser("click", ".console-ext-ops .ant-btn-link");
    await waitText(isDefault ? "Accounts following the platform" : "Accounts using this theme");
    assert(!(await evaluate('document.querySelector(".ant-modal")?.innerText.includes("Undo pending changes")')));
    await browser("press", "Escape");
    await wait('!document.querySelector(".ant-modal-mask")');
  }
  removable = { ...removable, running: "demo", generation: "kept", desired: "next",
    failure: { code: "EXTENSION_ARCHIVE_MISSING" }, history: [...removable.history,
      { manifest: { ...navigation, version: "2.0.0", theme: standard }, digest: "next", available: true }] };
  await open("/console-extensions");
  await waitText("The previous theme is still running");
  await waitText("Restore running version");
  await browser("find", "role", "button", "click", "--name", "Disable", "--exact");
  await waitText("Accounts using this theme");
  await browser("press", "Escape");
  await wait('!document.querySelector(".ant-modal-mask")');
  await switchLanguage("zh-CN");
  for (const [width, key] of [[1440, "demo-ok"], [390, "demo-ok"], [390, "demo-pending"]]) {
    removable = { id: "demo", key, revision: 1, configRevision: 0, generation: null, running: null, desired: null,
      uninstalled: false, cleanupPending: false, bindings: 0, history: [{ manifest: navigation, digest: "demo", available: true }] };
    await viewport(width);
    await open("/console-extensions");
    // Refocus after changing the emulated viewport; hidden tabs suspend the modal entrance frame.
    await browser("tab", "t1");
    await waitText(key);
    await browser("fill", ".console-ext-search input", "demo");
    const before = await evaluate("location.href");
    await browser("click", ".console-ext-ops .ant-btn-dangerous");
    await waitText("卸载并保留数据");
    await switchLanguage("en-US");
    await waitText("Uninstall and keep data");
    await fits();
    await switchLanguage("zh-CN");
    await waitText("卸载并保留数据");
    await wait("!document.getAnimations().some(a => a.playState === 'running')");
    await browser("click", ".ant-modal-footer .ant-btn-primary");
    await wait("!document.querySelector('.ant-modal-mask')");
    assert.equal(removable.revision, 2);
    await waitText("没有匹配的扩展");
    assert.equal(await evaluate("location.href"), before);
    assert.equal(await evaluate("document.querySelector('.console-ext-search input').value"), "demo");
    const pending = key === "demo-pending";
    await waitText(pending ? "请在「已卸载」中重试清理" : "可在「已卸载」中查看详情");
    await switchLanguage("en-US");
    await waitText(pending ? "Retry cleanup under “Uninstalled”" : "See “Uninstalled” for details");
    await fits();
    await switchLanguage("zh-CN");
    await waitText("没有匹配的扩展");
    assert.equal(removable.revision, 2);
    if (pending) {
      await browser("click", ".console-ext-toolbar .ant-select");
      const removed = '.ant-select-dropdown:not(.ant-select-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) .ant-select-item-option[title="已卸载"]';
      await browser("wait", removed);
      await browser("click", removed);
      await wait("location.search === '?status=removed'");
      await browser("find", "text", "重试清理", "click", "--exact");
      await waitText("重试清理 demo-pending");
      await wait("!document.getAnimations().some(a => a.playState === 'running')");
      await browser("click", ".ant-modal-footer .ant-btn-primary");
      await waitText("重新安装");
      await waitText("安装包已清理");
      assert.equal(await evaluate("location.search"), "?status=removed");
    }
    await fits();
  }
  removable = undefined;
  delete actor.permissions["extension.uninstall"];
  await open("/extensions/install/settings");
  await viewport(1440);
  await waitText("日志内容");
  await browser("find", "text", "日志内容", "click", "--exact");
  await waitText("日志内容查询成功，已完成");
  const openSettings = async () => {
    await browser("find", "text", "平台设置", "click", "--exact");
    await browser("wait", ".ant-drawer textarea");
    await wait(`document.querySelector('.ant-drawer .ant-btn-primary')?.getBoundingClientRect().right <= innerWidth &&
      !document.querySelector('.ant-drawer-content-wrapper[class*=motion]')`);
  };
  const saveSettings = () => browser("click", ".ant-drawer .ant-btn-primary");
  await openSettings();
  await saveSettings();
  await wait("!document.querySelector('.ant-drawer-mask')");
  assert.equal(saves.length, 0, "未修改的表单不能推进修订");
  await openSettings();
  await browser("fill", ".ant-drawer textarea", JSON.stringify({ note: note + "xx" }, null, 2));
  await saveSettings();
  await waitText("去除格式化空白后的 JSON 不能超过 8192 个字符。");
  assert.equal(saves.length, 0);
  await browser("fill", ".ant-drawer textarea", JSON.stringify({ note: note + "x" }, null, 2));
  await saveSettings();
  await waitText("配置字段无效");
  await waitText("config.data");
  await viewport(375);
  for (const [language, text] of [["en-US", "Invalid configuration field"], ["zh-CN", "配置字段无效"]]) {
    await switchLanguage(language);
    await waitText(text);
    await waitText("config.data");
    await fits();
    assert.equal(await evaluate("location.pathname"), "/extensions/install/settings");
    assert.equal(await evaluate("JSON.parse(document.querySelector('.ant-drawer textarea').value).note"), note + "x");
    assert.equal(saves.length, 1, "切换语言不应重复提交配置");
  }
  await viewport(1440);
  await saveSettings();
  await wait("!document.querySelector('.ant-drawer-mask')");
  assert.deepEqual(saves, Array(2).fill({ revision: 7, values: { data: { note: note + "x" } } }));
  await selected("日志查询");
  assert(!(await evaluate("document.querySelector('.sidebar-navigation').innerText")).match(/扩展资源|替换页/));
  await fits();
  await clickPage("报表模板");
  await waitText("报表内容");
  assert.equal(await evaluate("location.pathname"), "/extension-resources/acme.report");
  await selected("报表模板");
  await browser("back");
  await waitText("日志内容");
  await browser("forward");
  await waitText("报表内容");
  await clickPage("企业目录");
  await waitText("测试来源");
  await browser("find", "text", "立即冻结", "click", "--exact");
  await browser("wait", ".ant-modal");
  await browser("press", "Escape");
  await wait("!document.querySelector('.ant-modal-mask')");
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", ".ant-dropdown-menu");
  await browser("eval", 'document.querySelector(`[data-menu-id$="-dark"]`).click()');
  await browser("wait", "html[data-ms-theme=dark]");
  for (const width of [1280, 768, 390, 320]) {
    await viewport(width);
    await fits();
  }
  await browser("reload");
  await waitText("测试来源");
  await browser("wait", "#console-sidebar-expand");
  await browser("click", "#console-sidebar-expand");
  await browser("wait", ".mobile-navigation .sidebar-navigation");
  await browser("tab", "t1");
  await browser("scrollintoview", '.mobile-navigation .sidebar-navigation [title="审计日志"]');
  await wait(`document.querySelector('.mobile-navigation .sidebar-navigation [title="审计日志"]')?.getBoundingClientRect().left >= 0`);
  await clickPage("审计日志", ".mobile-navigation");
  await waitText("审计内容");
  await wait("!document.querySelector('.mobile-navigation .ant-drawer-mask')");
  await fits();
  await open("/extensions/install/custom");
  await waitText("报表内容");
  assert.equal(await evaluate("location.pathname"), "/extension-resources/acme.report");
  // An upgrade returns the resource registration first. Never mount a default list or discard the route.
  catalogDelay = 300;
  catalog = [{ ...item, generation: "two", digest: "next" }];
  types = [{ ...report, generation: "two" }];
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await waitText("升级后的报表");
  catalogDelay = 0;
  catalog = [];
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await wait('location.pathname === "/workbench"');
  assert(!(await evaluate("document.body.innerText")).includes("升级后的报表"));
  assert(!requests.includes("/api/extension-resources"), "a denied custom page must not fall back to the generic list");
  catalog = [item];
  types = [draft, report];
  await open("/extension-resources");
  await waitText("选择资源类型");
  await fits();
  await browser("find", "text", "报表模板 · acme.report", "click", "--exact");
  await waitText("报表内容");
  types = [report];
  await open("/extension-resources");
  await waitText("报表内容");
  assert.equal(await evaluate("location.pathname"), "/extension-resources/acme.report");
  types = [];
  fail = true;
  await open("/extension-resources");
  await waitText("无法加载扩展导航");
  fail = false;
  await browser("find", "first", ".content .ant-alert button", "click");
  await waitText("暂无可用资源类型");
  actor.permissions = { "extensionResource.read": "all" };
  requests.length = 0;
  types = [report];
  await open("/extension-resources/acme.report");
  await wait('location.pathname === "/workbench"');
  assert(!requests.includes("/api/extension-resources"), "extensionResource.read alone cannot open a bound view");
  types = [draft];
  await open("/extension-resources/acme.draft");
  await selected("工作模板");
  await waitText("暂无工作模板");
  assert(!requests.includes("/api/console-extensions/directory-status"));
  await fits();
  actor.permissions["extensionResource.write"] = "all";
  await open("/workbench");
  await waitText("暂未加入组织");
  await viewport(1440);
  await browser("click", ".shell-sidebar .ant-segmented-item:last-child");
  await waitText("暂无工作模板");
  await browser("find", "text", "新建工作模板", "click", "--exact");
  await browser("fill", ".ant-drawer-body input#name", "未保存");
  await browser("back");
  await waitText("放弃本次未保存的修改？");
  await browser("find", "text", "继续编辑", "click", "--exact");
  await wait("!document.querySelector('.ant-modal-mask')");
  assert.equal(await evaluate("document.querySelector('.ant-drawer-body input#name').value"), "未保存");
  assert.equal(await evaluate("location.pathname"), "/extension-resources/acme.draft");
  await browser("back");
  await waitText("放弃本次未保存的修改？");
  await browser("find", "text", "放弃修改并离开", "click", "--exact");
  await wait('location.pathname === "/workbench"');
  actor.permissions["extension.manage"] = "all";
  await open("/console-extensions");
  await waitText("运行中");
  // 已打开的管理页要主动发现后台熔断，不能依靠重新导航或手动刷新。
  worker = "tripped";
  await waitText("进程异常，已停止重试");
  assert(!await evaluate("document.body.innerText.includes('重试扩展进程')"));
  actor.permissions["extension.restart"] = "all";
  await browser("reload");
  await waitText("重试扩展进程");
  await viewport(390);
  await fits();
  await browser("find", "text", "重试扩展进程", "click", "--exact");
  for (const [language, text] of [["zh-CN", "扩展进程不可用"], ["en-US", "Extension process unavailable"], ["zh-CN", "扩展进程不可用"]]) {
    await switchLanguage(language);
    await waitText(text);
    await fits();
    assert.equal(retries, 1);
  }
  await browser("eval", `Array.from(document.querySelectorAll("button")).find(button => button.innerText.replaceAll(" ", "") === "刷新").click()`);
  await wait("!document.body.innerText.includes('扩展进程不可用')");
  assert.equal(retries, 1);
  await browser("find", "text", "重试扩展进程", "click", "--exact");
  await waitText("运行中");
  assert.equal(worker, "running");
  assert.equal(restarts, 0);
  await viewport(1440);
  const openThemeSelector = async expected => {
    await browser("find", "text", "主题管理", "click", "--exact");
    await waitText(expected);
    await wait('document.querySelector(".ant-drawer-open .ant-select-single")?.getBoundingClientRect().right <= innerWidth && !document.querySelector(".ant-drawer-content-wrapper[class*=motion]")');
    await browser("click", ".ant-drawer-open .ant-select-single");
  };
  await openThemeSelector("平台默认主题");
  await wait(`document.querySelector('.ant-select-item-option[title="Forest · forest"]')?.getBoundingClientRect().width > 0 &&
    !document.querySelector('.ant-select-dropdown[class*="slide-"], .ant-drawer-content-wrapper[class*="-enter"]')`);
  assert(await evaluate(`!!document.querySelector('.ant-select-item-option[title="Forest · other"]')`));
  await browser("click", '.ant-select-item-option[title="Forest · forest"]');
  await wait('document.querySelector(".ant-drawer-open .ant-drawer-footer .ant-btn-primary")?.disabled === false');
  await browser("click", ".ant-drawer-open .ant-drawer-footer .ant-btn-primary");
  await wait('!document.querySelector(".ant-drawer-open")');
  assert.deepEqual(themePolicy, { defaultKey: "forest", allowedKeys: [], revision: 1 });
  await openThemeSelector("Forest");
  const builtinForest = '.ant-select-item-option[title="深绿（系统内置）"]';
  await wait(`document.querySelector('${builtinForest}')?.getBoundingClientRect().width > 0 &&
    !document.querySelector('.ant-select-dropdown[class*="slide-"]')`);
  await browser("click", builtinForest);
  await wait('!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")');
  await browser("click", ".ant-drawer-open .ant-select-multiple");
  await wait(`document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) ${builtinForest}')?.getBoundingClientRect().width > 0 &&
    !document.querySelector('.ant-select-dropdown[class*="slide-"]')`);
  assert(await evaluate(`!!document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) [title="Forest · forest"]')`));
  await browser("click", `.ant-select-dropdown:not(.ant-select-dropdown-hidden) ${builtinForest}`);
  await browser("click", ".ant-drawer-open .ant-drawer-title");
  await wait('!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")');
  await browser("click", ".ant-drawer-open .ant-drawer-footer .ant-btn-primary");
  await wait('!document.querySelector(".ant-drawer-open")');
  assert.deepEqual(themePolicy, { defaultKey: null, allowedKeys: ["builtin:forest"], revision: 2 });
  // A 409 conflict must unlock closing the policy drawer even if background GETs stall.
  await openThemeSelector("深绿（系统内置）");
  await wait(`document.querySelector('.ant-select-item-option[title="Forest · forest"]')?.getBoundingClientRect().width > 0 &&
    !document.querySelector('.ant-select-dropdown[class*="slide-"]')`);
  await browser("click", '.ant-select-item-option[title="Forest · forest"]');
  themePolicy = { ...themePolicy, revision: 3 };
  themePolicyRefreshGate = Promise.withResolvers();
  await browser("click", ".ant-drawer-open .ant-drawer-footer .ant-btn-primary");
  await Promise.race([themePolicyConflictRefresh.promise, Bun.sleep(5000).then(() => assert.fail("Missing theme policy refresh"))]);
  await waitText("扩展状态已变化，请刷新后重试");
  await wait(`getComputedStyle(document.documentElement).getPropertyValue("--ms-brand").trim() === "${illustrated.dark.brand}"`);
  assert(await evaluate('document.querySelector(".ant-drawer-open .ant-drawer-footer .ant-btn-primary").disabled && !document.querySelector(".ant-drawer-open .ant-drawer-close").disabled'));
  await browser("click", ".ant-drawer-open .ant-drawer-close");
  await wait('!document.querySelector(".ant-drawer-open")');
  themePolicyRefreshGate.resolve();
  themePolicyRefreshGate = undefined;
  assert.equal(themePolicyWrites.filter(entry => entry.revision === 2).length, 1);
  assert.equal(themePolicy.revision, 3);
  await openThemeSelector("深绿（系统内置）");
  await wait(`document.querySelector('.ant-select-item-option[title="Forest · other"]')?.getBoundingClientRect().width > 0 &&
    !document.querySelector('.ant-select-dropdown[class*="slide-"]')`);
  await browser("click", '.ant-select-item-option[title="Forest · other"]');
  await browser("click", ".ant-drawer-open .ant-drawer-footer .ant-btn-primary");
  await wait('!document.querySelector(".ant-drawer-open")');
  assert.deepEqual(themePolicy, { defaultKey: "other", allowedKeys: ["builtin:forest"], revision: 4 });
  assert(!await evaluate('document.body.innerText.includes("主题策略审计")'));
  await waitText("重启控制台");
  await waitText("企业扩展安装包为 ZIP，最大 64 MiB");
  await browser("find", "text", "重启控制台", "click", "--exact");
  await waitText("确认重启");
  await browser("find", "text", "确认重启", "click", "--exact");
  await waitText("正在等待控制台恢复");
  await browser("reload");
  await waitText("控制台已恢复，已核对全部扩展的运行状态。");
  assert.equal(restarts, 1);
  assert(interruptedReads > 0);
  restartMode = "manual";
  await browser("reload");
  await waitText("查看重启指引");
  await browser("find", "text", "查看重启指引", "click", "--exact");
  await waitText("已操作，检查状态");
  restarts++;
  recoveryReads = 1;
  await browser("find", "text", "已操作，检查状态", "click", "--exact");
  await waitText("正在等待控制台恢复");
  await waitText("控制台已恢复，已核对全部扩展的运行状态。");
  assert.equal(restarts, 2);
  stopped = true;
  runtimeCleanup = { retries: 3, failure: "schedule", failedAt: Date.now() };
  delete actor.permissions["extension.restart"];
  await browser("reload");
  await waitText("运行资源清理失败");
  assert(!await evaluate("document.body.innerText.includes('重试清理')"));
  await browser("find", "text", "查看诊断", "click", "--exact");
  await waitText("定时任务尚未确认退出");
  for (const [language, text] of [["en-US", "Task termination is unconfirmed"], ["zh-CN", "定时任务尚未确认退出"]]) {
    await switchLanguage(language);
    await waitText(text);
    assert.equal(cleanupAttempts, 0);
  }
  await fits();
  await browser("press", "Escape");
  await wait("!document.querySelector('.ant-drawer-mask')");
  actor.permissions["extension.restart"] = "all";
  await viewport(390);
  await browser("reload");
  await waitText("重试清理");
  await fits();
  await browser("find", "text", "重试清理", "click", "--exact");
  await waitText("扩展状态已变化，请刷新后重试");
  await fits();
  await browser("find", "text", "重试清理", "click", "--exact");
  await waitText("后台已停用，入口待重启移除");
  assert.equal(cleanupAttempts, 2);
  assert.equal(restarts, 2);
  actor.permissions = {};
  catalog = [shortcuts];
  await open("/extensions/tools/shortcuts");
  await waitText("在侧边栏切换工作与管理");
  await selected("快捷操作");
  assert.equal(await evaluate("document.querySelector('.console-mode-switch') === null"), true);
  for (const width of [1440, 375, 320]) {
    await viewport(width);
    await browser("click", 'button[aria-label="导航帮助"]');
    await wait("document.querySelector('.ant-drawer-body')?.innerText.includes('在侧边栏切换工作与管理')");
    await fits();
    await browser("press", "Escape");
    await wait("!document.querySelector('.ant-drawer-mask')");
    await browser("click", 'button[aria-label="账号与切换"]');
    await clickAction("账号帮助");
    await waitText("从账号菜单添加或切换账号");
    await fits();
    await browser("press", "Escape");
    await wait("!document.querySelector('.ant-drawer-mask')");
  }
  catalog = [{ ...shortcuts, slots: [...shortcuts.slots, { at: "header.actions", key: "other", title: "另一个入口", order: 1 }] }];
  await browser("reload");
  await waitText("在侧边栏切换工作与管理");
  await browser("click", 'button[aria-label="扩展快捷操作"]');
  await waitText("另一个入口");
  await fits();
  await clickAction("导航帮助");
  await wait("document.querySelector('.ant-drawer-body')?.innerText.includes('在侧边栏切换工作与管理')");
  catalog = [];
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await wait('location.pathname === "/workbench" && !document.querySelector(".ant-drawer-mask")');

  actor.permissions = { "extension.read": "all", "knowledge.read": "all" };
  catalog = [langfuse, inspector];
  await viewport(1440);
  await open("/knowledge");
  await waitText(library.name);
  await browser("click", ".knowledge-name");
  await waitText("平台资源 ID");
  await wait(`!document.querySelector('.ant-drawer-content-wrapper[class*=motion]') &&
    !document.getAnimations().some(a => a.playState === 'running')`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.ant-drawer [role=tab]'), t => t.textContent.trim()).slice(-2)`), ["诊断", "观测"]);
  assert(!requests.includes("/api/v1/extensions/inspector/assets/new"));
  const diagnose = 'input[aria-label="诊断对象"]';
  const tab = title => browser("find", "role", "tab", "click", "--name", title, "--exact");
  await tab("诊断");
  await browser("wait", diagnose);
  assert.deepEqual(await evaluate(`JSON.parse(document.querySelector('${diagnose}').value)`), { knowledgeId: library.id });
  await browser("fill", diagnose, "未提交的诊断");
  await tab("观测");
  await waitText("演示项目 · 密钥已配置");
  await wait(`!document.querySelector('${diagnose}')`);
  await tab("诊断");
  await browser("wait", diagnose);
  assert.deepEqual(await evaluate(`JSON.parse(document.querySelector('${diagnose}').value)`), { knowledgeId: library.id });
  catalog = [langfuse];
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await wait(`!document.querySelector('${diagnose}') && document.querySelector('.ant-drawer [role=tab][aria-selected=true]')?.textContent.includes('知识库详情')`);
  await fits();
  console.log("PASS dynamic routes, permission loss, restart, mobile, history, dirty forms, slot ordering, context, legacy tab and unmount");
} catch (error) {
  console.error(await evaluate("({ path: location.pathname, width: innerWidth, scroll: document.documentElement.scrollWidth, text: document.body.innerText.slice(0, 500) })"));
  throw error;
} finally {
  themePolicyRefreshGate?.resolve();
  await browser("close").catch(() => {});
  await server.stop(true);
}
