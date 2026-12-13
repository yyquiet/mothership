import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { success, failure } from "./api-fixture.ts";

const run = promisify(execFile);
const session = "ms-nav-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, ...args], { timeout: 20000 });
const evaluate = async code => JSON.parse((await browser("--json", "eval", code)).stdout).data.result;
const wait = code => browser("wait", "--fn", code);
const waitText = text => browser("wait", "--text", text);
const viewport = width => browser("set", "viewport", String(width), "844");
const fits = async () => assert(await evaluate("document.documentElement.scrollWidth <= innerWidth"), "page overflows viewport");
const actor = { userId: crypto.randomUUID(), email: "admin@sample.test", name: "测试账号", platformRoles: [],
  permissions: { "extension.read": "all", "extension.manage": "all", "extensionResource.read": "all" } };
const item = { id: "install", generation: "one", key: "acme", digest: "sha", slots: [], operations: [],
  groups: [{ key: "observability", title: "可观测性", order: 300, icon: "LineChartOutlined" }],
  pages: [{ key: "settings", title: "日志查询", group: "observability" },
    { key: "audit", title: "审计日志", group: null }, { key: "custom", title: "替换页", resourceType: "acme.report" }] };
const report = { key: "report", title: "报表模板", installationId: item.id, generation: item.generation, pageKey: "custom",
  type: "acme.report", protocol: 1, fields: {}, inputs: {}, tool: "readReport", description: "管理报表" };
const draft = { ...report, key: "draft", type: "acme.draft", title: "工作模板", pageKey: undefined };
let catalog = [item], types = [report, draft], fail = false, catalogDelay = 0;
const requests = [];
let restarts = 0, unavailableUntil = 0, interruptedReads = 0;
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
  if (path === "/api/console-extensions/restart") {
    restarts++;
    unavailableUntil = Date.now() + 1500;
    return success({});
  }
  if (path === "/api/console-extensions") return success({
    items: [], builtins: [], storage: true, safe: false, sdkVersion: "1.1.0",
    restart: { pending: false, mode: "automatic", bootId: String(restarts), snapshot: "test" },
  });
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
  if (path === "/api/v1/extensions/install/assets/next") return new Response('export function register() { return { pages: { custom: () => "升级后的报表" } } }',
    { headers: { "Content-Type": "text/javascript" } });
  if (path === "/api/v1/extensions/install/assets/sha") return new Response(`export function register() {
    return { pages: { settings: () => "日志内容", audit: () => "审计内容", custom: () => "报表内容" } };
  }`, { headers: { "Content-Type": "text/javascript" } });
  if (path.startsWith("/api/")) return success([]);
  const file = Bun.file(resolve("app/web/dist", path.startsWith("/assets/") ? path.slice(1) : "index.html"));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
} });
const open = path => browser("open", server.url.origin + path);
const selected = title => wait(`document.querySelector(".shell-sidebar .ant-menu-item-selected")?.innerText.includes(${JSON.stringify(title)})`);
const clickPage = (title, scope = ".shell-sidebar") => browser("click", `${scope} .sidebar-navigation [title="${title}"]`);
try {
  await open("/extensions/install/settings");
  await viewport(1440);
  await waitText("日志内容");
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
  await browser("find", "text", "深色", "click", "--exact");
  await browser("wait", "html[data-ms-theme=dark]");
  for (const width of [1280, 768, 390, 320]) {
    await viewport(width);
    await fits();
  }
  await browser("click", "#console-sidebar-expand");
  await browser("wait", ".mobile-navigation .sidebar-navigation");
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
  assert(!requests.includes("/api/console-extensions/catalog") && !requests.includes("/api/console-extensions/directory-status"));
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
  actor.permissions["extension.restart"] = "all";
  await open("/console-extensions");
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
  console.log("PASS dynamic routes, permission loss, restart, directory modal, mobile, history, bookmarks, retry and dirty forms");
} catch (error) {
  console.error(await evaluate("({ path: location.pathname, width: innerWidth, scroll: document.documentElement.scrollWidth, text: document.body.innerText.slice(0, 500) })"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.stop(true);
}
