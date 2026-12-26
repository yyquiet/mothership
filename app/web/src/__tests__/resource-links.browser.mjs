// Run against the production build. Selecting a profile is a local UI action.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { success, failure } from "./api-fixture.ts";
import { illustrated as visualTheme } from "./theme-fixture.ts";

const session = "ms-links-" + crypto.randomUUID();
const dist = process.env.RESOURCE_LINKS_WEB_DIST ?? "app/web/dist";
const run = promisify(execFile);
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
const evaluate = async script => JSON.parse((await browser("--json", "eval", script)).stdout).data.result;
const wait = script => browser("wait", "--fn", script);
const text = value => wait(`document.body.innerText.includes(${JSON.stringify(value)})`);
const permissions = { "organization.read": "all", "member.read": "all", "workspace.read": "all", "user.read": "all" };
const actor = { userId: "admin", email: "test@example.test", name: "Admin", permissions, platformRoles: [] };
const org = { id: "team", active: true, name: "Team A", permissions };
const users = ["guest", "owner"].map(id => ({ id, name: "Nova", active: true, email: id + "@example.test", role: null,
  createdAt: "2026-12-01", updatedAt: "2026-12-01", organizations: [{ ...org, memberId: "member-" + id, memberActive: true }] }));
const workspaces = users.map(member => ({ id: "ws-" + member.id, memberId: "member-" + member.id, member,
  image: "runtime", cpu: 1, diskGb: 10, memoryMb: 2048, actions: {}, state: "ready", nodeId: "node" }));
const unexpected = [];
let forest = false;
let failedList;
const calls = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const path = new URL(request.url).pathname;
  calls.push(path);
  if (path === failedList) return failure(503, "UNAVAILABLE", "List unavailable");
  if (request.method === "GET") switch (path) {
    case "/api/me": return success(actor);
    case "/api/model-gateway/mine": return failure(403, "PERMISSION_DENIED", "Denied");
    case "/api/account-sessions": return success([]);
    case "/api/console-extensions/appearance": return success(null);
    case "/api/console-extensions/theme": return success({ choices: [], defaultKey: forest ? null : "example", selectedKey: null, theme: forest ? null : visualTheme });
    case "/api/console-extensions/catalog": return success([]);
    case "/api/organizations": return success([org]);
    case "/api/users": return success(users);
    case "/api/invitations": return success([]);
    case "/api/organizations/team/sandboxes": return success(workspaces);
    case "/api/organizations/team/sandboxes/ws-guest/diagnostic": return success({ workspace: workspaces[0], dsh: "ready" });
  }
  if (path.startsWith("/api/")) {
    unexpected.push(path);
    return failure(403, "PERMISSION_DENIED", "Denied");
  }
  return new Response(Bun.file(resolve(dist, path.startsWith("/assets/") ? path.slice(1) : "index.html")));
} });

async function mobileHistory() {
  const settled = () => wait("!document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)");
  await browser("set", "viewport", "390", "844");
  await browser("open", server.url.origin + "/users");
  await text("guest@example.test");
  await browser("click", "#console-sidebar-expand");
  await browser("wait", ".mobile-navigation .sidebar-navigation");
  await settled();
  await browser("click", '.mobile-navigation [title="组织管理"]');
  await browser("wait", '[data-kind="organization"] .ms-resource-row-button');
  await settled();
  await browser("fill", ".identity-user-search input", "Team");
  const entry = () => evaluate("({ index: history.state.__TSR_index, key: history.state.__TSR_key, length: history.length, time: performance.timeOrigin })");
  const list = await entry();
  await browser("click", ".ms-resource-row-button");
  await browser("wait", "dialog[open]");
  const detail = await entry();
  assert.equal(detail.index, list.index + 1);
  assert.notEqual(detail.key, list.key);
  assert.equal(detail.length, list.length + 1);
  await evaluate("history.back()");
  await wait('!document.querySelector("dialog[open]") && document.activeElement.matches(".ms-resource-row-button")');
  await evaluate("history.forward()");
  await browser("wait", "dialog[open] .ant-btn-primary");
  assert.deepEqual(await entry(), detail, "Forward restores the original inspector without pushing");

  await browser("click", "dialog[open] .ant-btn-primary");
  await wait('!!document.querySelector("#edit-organization input") && !history.state.__mothershipResourceBrowser');
  await browser("fill", "#edit-organization input", "Draft name");
  const checkDraft = async expected => {
    await wait(`history.state.__TSR_key === ${JSON.stringify(expected.key)} && !document.querySelector(".ant-modal")`);
    assert.deepEqual(await entry(), expected, "no reload or duplicate entry");
    assert.equal(await evaluate('document.querySelector("#edit-organization input")?.value'), "Draft name");
    assert.equal(await evaluate('document.querySelector(".identity-user-search input").value'), "Team");
    assert.equal(await evaluate('document.querySelectorAll("dialog[open], .ant-drawer-open").length'), 1);
  };
  await evaluate("history.forward()");
  await checkDraft(detail);
  await evaluate("history.back()");
  await checkDraft({ ...list, length: detail.length });

  // Traversing an expired inspector must not compete with an existing discard dialog.
  await browser("click", ".ms-work-drawer-footer .ant-btn-default");
  await text("继续编辑");
  await evaluate("history.forward()");
  await wait("!!history.state.__mothershipResourceBrowser");
  await settled();
  assert.equal(await evaluate('document.querySelectorAll(".ant-modal").length'), 1);
  await browser("find", "text", "继续编辑", "click", "--exact");
  await checkDraft(detail);

  // A real departure from that same entry must still be blocked and roll back the full distance.
  await evaluate("history.go(-2)");
  await text("放弃修改并离开");
  await settled();
  await browser("find", "text", "继续编辑", "click", "--exact");
  await checkDraft(detail);
  await evaluate("history.back()");
  await checkDraft({ ...list, length: detail.length });
  await evaluate("history.back()");
  await text("放弃修改并离开");
  await settled();
  await browser("find", "text", "放弃修改并离开", "click", "--exact");
  await text("guest@example.test");
  assert.equal(await evaluate("location.pathname"), "/users");
  await evaluate("history.forward()");
  await browser("wait", '[data-kind="organization"] .ms-resource-row-button');
  await evaluate("history.forward()");
  await wait("!!history.state.__mothershipResourceBrowser");
  await browser("click", ".ms-resource-row-button");
  await browser("wait", "dialog[open]");
  assert.equal((await entry()).length, detail.length, "reopening reuses the expired entry after remount");
  await browser("click", ".ms-resource-browser-dialog-bar button");
  await wait('!history.state.__mothershipResourceBrowser && !document.querySelector("dialog[open]")');
  assert.equal((await entry()).key, list.key);

  // A new account may replace the entry below an expired inspector with its landing page.
  await evaluate('history.replaceState(history.state, "", "/users"); window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }))');
  await text("guest@example.test");
  await evaluate("history.forward()");
  await browser("wait", '[data-kind="organization"] .ms-resource-row-button');
  const stale = await entry();
  await browser("click", ".ms-resource-row-button");
  await browser("wait", "dialog[open] .ant-btn-primary");
  assert.equal((await entry()).index, stale.index + 1);
  await browser("click", "dialog[open] .ant-btn-primary");
  await wait(`!!document.querySelector("#edit-organization input") && history.state.__TSR_key === ${JSON.stringify(stale.key)}`);
  assert.equal(await evaluate("location.pathname"), "/organizations");
}

try {
  await browser("set", "media", "light", "reduced-motion");
  permissions["organization.update"] = "all";
  await mobileHistory();
  delete permissions["organization.update"];
  for (forest of [false, true]) for (const width of [1280, 320]) {
    await browser("set", "viewport", String(width), "840");
    for (const [route, marker] of [["/organizations", "Team A"], ["/users", "guest@example.test"], ["/", "Nova"]]) {
      calls.length = 0;
      await browser("open", server.url.origin + route);
      await text(marker);
      await browser("wait", ".ms-resource-row-button");
      if (!forest && route === "/organizations")
        await wait('document.querySelector(".ms-page-heading-scene img")?.naturalWidth > 0');
      if (width === 320) await browser("click", ".ms-resource-row-button");
      await browser("wait", ".ms-resource-inspector");
      assert.equal(await evaluate("location.search"), "");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      assert.deepEqual(calls.filter(path => path.endsWith("/members") || path.endsWith("/diagnostic")), []);
      assert.equal(calls.filter(path => path.endsWith("/sandboxes")).length, route === "/" ? 1 : 0);
      if (width === 1280 && route !== "/organizations") {
        await browser("fill", ".identity-user-search input", "guest");
        failedList = route === "/" ? "/api/organizations/team/sandboxes" : "/api/users";
        await evaluate('window.dispatchEvent(new Event("visibilitychange"))');
        await browser("wait", ".ms-page .ant-alert-error");
        assert(await evaluate(`document.querySelector(".identity-user-search input")?.value === "guest" &&
          document.querySelector(".ms-resource-inspector")?.innerText.includes("guest@example.test") &&
          !document.querySelector(".ms-page").innerText.includes("owner@example.test")`), route + " lost the filtered snapshot");
        // The same query remains readable after temporarily navigating away during a 503.
        await evaluate('history.pushState(null, "", "/organizations"); window.dispatchEvent(new PopStateEvent("popstate"))');
        await wait('location.pathname === "/organizations" && document.querySelector(".ms-resource-inspector-title")?.textContent.includes("Team A")');
        await evaluate('history.back()');
        await wait(`location.pathname === "${route}" && !!document.querySelector(".ms-page .ant-alert-error")`);
        await wait('document.querySelector(".ms-resource-inspector")?.innerText.includes("guest@example.test")');
        failedList = undefined;
        await evaluate('window.dispatchEvent(new Event("visibilitychange"))');
        await wait('!document.querySelector(".ms-page .ant-alert-error")');
      }
      if (route === "/") {
        await evaluate(`[...document.querySelectorAll("button")].find(b => b.textContent.replace(/\\s/g, "") === "诊断").click()`);
        await text("可访问");
        assert.deepEqual(calls.filter(path => path.endsWith("/diagnostic")), ["/api/organizations/team/sandboxes/ws-guest/diagnostic"]);
      }
    }
  }
  assert.deepEqual(unexpected, []);
  console.log("PASS mobile inspector history and draft protection, desktop/mobile directories and workspaces, no extra roster or implicit diagnostic calls");
} catch (error) {
  console.error(calls, await evaluate("document.body.innerText.slice(0, 900)"));
  throw error;
} finally {
  await browser("close");
  server.stop(true);
}
