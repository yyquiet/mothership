import { success, failure } from "./api-fixture.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { workbenchReconnectUrl } from "../../../../packages/dsh-integration/contracts.ts";

const run = promisify(execFile), session = "workbench-console-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
/** Uses observed accessibility references for Ant Design's wrapped controls. */
async function reference(role, label) {
  const snapshot = (await browser("snapshot", "-i")).stdout;
  const line = snapshot.split("\n").find(row => row.includes(`${role} "${label}"`));
  const match = line?.match(/\bref=(e\d+)/);
  assert(match, snapshot);
  return "@" + match[1];
}
const context = { workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), userId: crypto.randomUUID() };
const other = crypto.randomUUID();
const account = id => ({ userId: id, name: id === context.userId ? "原账号" : "其他账号", email: id + "@example.test", platformAdmin: false, platformRoles: [], permissions: {} });
let active = other, signedIn = true;
let launchAttempts = 0, starts = 0, stopped = false;
const calls = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/api/me") return signedIn ? success(account(active)) : failure(401, "UNAUTHENTICATED", "Sign in required");
  if (path === "/api/console-extensions/catalog") return success([]);
  if (path === "/api/account-sessions") return success(signedIn ? [context.userId, other].map(id => ({ ...account(id), id })) : []);
  if (path === "/api/auth/sign-in/email") { signedIn = true; active = context.userId; return Response.json({ ok: true }); }
  if (path.endsWith("/activate")) { active = path.split("/").at(-2); return success({ ok: true }); }
  if (path === "/api/organizations") return success([{ id: context.organizationId, name: "原组织", active: true, role: "member", permissions: { "workspace.read": "self", "workspace.start": "self", "workspace.open": "self", "workbench.manage": "self" } }]);
  const workspace = () => ({ id: context.workspaceId, state: stopped ? "stopped" : "ready", operation: null,
    retained: false, expiresAt: new Date(Date.now() + 60000).toISOString() });
  if (path.endsWith("/workbenches")) return failure(404, "NOT_FOUND", "Local workbenches disabled");
  if (path.endsWith("/sandboxes/mine")) return success(workspace());
  if (path.endsWith("/start")) { starts++; stopped = false; return success(workspace()); }
  if (path.endsWith("/connect")) {
    assert.equal(request.headers.get("X-Mothership-Account"), context.userId);
    const body = await request.json().catch(() => null);
    if (!body && ++launchAttempts === 1) return failure(425, "NOT_READY", "DSH is starting");
    calls.push(body);
    return success({ url: new URL("/_handoff", server.url).href, ticket: "a".repeat(32) });
  }
  if (path.startsWith("/api/")) return success(null);
  if (path === "/_handoff") {
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("origin"), server.url.origin);
    assert.equal(await request.text(), "ticket=" + "a".repeat(32));
    return new Response("<meta charset=utf-8><h1>连接已恢复</h1>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  const file = Bun.file(resolve("app/web/dist", path === "/workbench" ? "index.html" : path.slice(1)));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
} });
const returnTo = "/?workspace=original#session-original";
try {
  const url = workbenchReconnectUrl(server.url.href, context, returnTo);
  await browser("open", url);
  await browser("wait", "--text", "请切换回原工作台账号");
  assert.equal(calls.length, 0);
  await browser("find", "role", "button", "click", "--name", "账号与切换", "--exact");
  await browser("wait", "--text", account(context.userId).email);
  await browser("wait", ".ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) .account-option");
  const menu = (await browser("snapshot", "-i")).stdout;
  const original = menu.match(/menuitem "原账号[^\n]*\[ref=(e\d+)\]/);
  assert(original, menu);
  await browser("click", "@" + original[1]);
  await browser("wait", "--text", "连接已恢复");
  assert.deepEqual(calls, [{ returnTo }]);
  console.log("PASS wrong account denied; explicit account switch preserves the exact reconnect destination");
  await browser("open", workbenchReconnectUrl(server.url.href, { ...context, organizationId: crypto.randomUUID() }, returnTo));
  await browser("wait", "--text", "原工作台组织已不可访问");
  assert.equal(calls.length, 1);
  const unavailable = (await browser("snapshot", "-i")).stdout;
  const back = unavailable.match(/(?:link|button) "返回工作区"[^\n]*\[ref=(e\d+)\]/);
  assert(back, unavailable);
  await browser("click", "@" + back[1]);
  await browser("wait", "--text", "打开 DSH 工作台");
  assert.equal(new URL((await browser("get", "url")).stdout.trim()).search, "");
  await browser("open", workbenchReconnectUrl(server.url.href, { ...context, workspaceId: crypto.randomUUID() }, returnTo));
  await browser("wait", "--text", "原工作台已不可访问");
  assert.equal(calls.length, 1);
  console.log("PASS unavailable organization and replaced workspace cannot silently connect to another target");
  signedIn = false;
  await browser("open", url);
  await browser("wait", "--text", "登录工作台");
  await browser("fill", await reference("textbox", "工作邮箱"), "original@example.test");
  await browser("fill", await reference("textbox", "密码"), "fixture-password");
  await browser("click", await reference("button", "登录工作台"));
  await browser("wait", "--text", "连接已恢复");
  assert.deepEqual(calls, [{ returnTo }, { returnTo }]);
  console.log("PASS expired login returns to the original workbench handoff after signing in");
  stopped = true;
  await browser("open", server.url.origin + "/workbench");
  await browser("wait", "--text", "打开 DSH 工作台");
  await browser("eval", "window.savedOpen = window.open; window.open = () => null");
  await browser("click", await reference("button", "打开 DSH 工作台"));
  await browser("wait", "--text", "浏览器已拦截新标签页");
  assert.equal(starts, 0);
  await browser("eval", "window.open = window.savedOpen");
  await browser("click", await reference("button", "打开 DSH 工作台"));
  await browser("tab", "t2");
  await browser("wait", "--text", "连接已恢复");
  assert.equal(starts, 1);
  assert.equal(launchAttempts, 2);
  await browser("tab", "t1");
  assert.equal((await browser("get", "url")).stdout.trim(), server.url.origin + "/workbench");
  console.log("PASS blocked popup, explicit startup and a 425 retry preserve the original console tab");
} catch (error) {
  console.error((await browser("snapshot").catch(() => ({ stdout: "" }))).stdout);
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.stop(true);
}
