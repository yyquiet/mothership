// Run from the repository root after build:web. No network access beyond this local fixture.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const session = "identity-invitations-" + crypto.randomUUID();
const browser = async (...args) => (await execute("agent-browser", ["--session", session, ...args], { timeout: 25000 })).stdout.trim();
const evaluate = async expression => JSON.parse(await browser("--json", "eval", expression)).data.result;
const wait = expression => browser("wait", "--fn", expression);
const see = text => wait("document.body.innerText.includes(" + JSON.stringify(text) + ")");
const ready = () => wait("!document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)");
const fits = () => wait("document.documentElement.scrollWidth <= innerWidth");
const actor = { userId: "actor", email: "member@example.test", name: "Member", platformRoles: [],
  permissions: { "extension.manage": "all", "user.read": "all", "member.read": "all", "invitation.read": "all", "invitation.revoke": "all" } };
const organization = { id: "org", name: "Example", active: true, memberId: "member", permissions: actor.permissions };
const pending = { id: "pending", role: "member", organizationId: "org", organization, email: actor.email,
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString() };
const writes = [];
const dist = process.env.IDENTITY_WEB_DIST ?? "app/web/dist";
let trace, signedIn = true, loginUnavailable = false;
function reply(data, code, status = code ? 409 : 200, params) {
  const requestId = crypto.randomUUID();
  if (code) trace = requestId;
  return Response.json(code ? { error: { code, message: "Safe legacy message", details: { params } }, requestId } : { data, requestId },
    { status, headers: { "X-Request-Id": requestId } });
}
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (request.method !== "GET") writes.push(path);
  switch (path) {
    case "/health": return Response.json({});
    case "/api/console-extensions/appearance": return reply(null);
    case "/api/me": return signedIn ? reply(actor) : reply(null, "UNAUTHENTICATED", 401);
    case "/api/auth/sign-in/email":
      if (loginUnavailable) {
        trace = crypto.randomUUID();
        return Response.json({ code: "INTERNAL_ERROR", error: "private-marker" }, { status: 500, headers: { "X-Request-Id": trace } });
      }
      return Response.json({ code: "ACCOUNT_SESSION_LIMIT", error: "private-marker", params: { limit: 7 } }, { status: 409 });
    case "/api/console-extensions/directory-status": return reply({ hasDirectory: true });
    case "/api/enterprise-directories":
      return reply([{ id: "dir", name: "Team", active: true, available: true, generation: "1", resources: [], revision: 1 }]);
    case "/api/enterprise-directories/dir/snapshot": return reply(null, "DIRECTORY_SNAPSHOT_SIZE_LIMIT", 413, { maxBytes: 3145728 });
    case "/api/organizations": return reply([organization]);
    case "/api/account-sessions": return reply(signedIn ? [{ ...actor, id: actor.userId }] : []);
    case "/api/organizations/org/members":
    case "/api/users":
    case "/api/console-extensions/catalog": return reply([]);
    case "/api/invitations/preview": return (await request.json()).token === "expired"
      ? reply(null, "INVITATION_EXPIRED") : reply({ ...pending, hasAccount: true });
    case "/api/invitations/accept": return (await request.json()).token === "legacy"
      ? reply(null, "PERMISSION_DENIED", 403) : reply(null, "INVITATION_REVOKED");
    case "/api/invitations":
    case "/api/organizations/org/invitations": return reply([pending]);
    case "/api/invitations/pending": return reply(null, "INVITATION_ALREADY_ACCEPTED");
    case "/api/organizations/org/invitations/pending": return reply(null, "INVITATION_EXPIRED");
  }
  if (path.startsWith("/api/")) return new Response(null, { status: 404 });
  return new Response(Bun.file(resolve(dist, path.startsWith("/assets/") ? path.slice(1) : "index.html")));
} });
async function change(code) {
  await browser("tab", "new", server.url.origin + "/health");
  await browser("eval", "localStorage.setItem('mothership:language', " + JSON.stringify(code) + ")");
  await browser("tab", "close");
  await browser("tab", "t1");
  await wait("document.documentElement.lang === " + JSON.stringify(code));
}
async function checkTrace() {
  await ready();
  await browser("click", "details.ms-failure-details summary");
  await wait("!!document.querySelector('details.ms-failure-details[open]')");
  await see(trace);
  await fits();
}
try {
  await browser("set", "viewport", "1440", "900");
  await browser("open", server.url.origin + "/invite#expired");
  await browser("wait", ".auth-page .ant-select");
  await browser("click", ".auth-page .ant-select");
  await browser("wait", ".ant-select-item-option-content");
  await browser("eval", "[...document.querySelectorAll('.ant-select-item-option-content')].find(el => el.textContent === 'English').click()");
  await see("This invitation has expired.");
  await checkTrace();
  await browser("set", "viewport", "375", "812");
  await browser("open", server.url.origin + "/invite#pending");
  await browser("wait", ".auth button[type=submit]");
  await browser("click", ".auth button[type=submit]");
  await see("This invitation was revoked.");
  await see("Go to platform");
  await checkTrace();
  await change("zh-CN");
  await see("邀请已撤销");
  await see(trace);
  assert.equal(await evaluate("location.hash"), "#pending");
  assert.equal(await evaluate("document.querySelector('.auth form') === null"), true);
  await fits();
  await browser("open", server.url.origin + "/invite#legacy");
  await browser("wait", ".auth button[type=submit]");
  await browser("click", ".auth button[type=submit]");
  await see("刷新页面，重新核对邀请和当前登录账号");
  await checkTrace();
  await change("en-US");
  await see("Refresh the page and check the invitation and your current account");
  await see(trace);
  assert.equal(await evaluate("document.body.innerText.includes('Safe legacy message')"), false);
  assert.equal(await evaluate("!!document.querySelector('.auth form')"), true);
  await fits();
  await change("zh-CN");
  await see("刷新页面，重新核对邀请和当前登录账号");
  for (const [path, zh, en] of [
    ["/members", "邀请已过期，无法撤销", "This invitation has expired and can’t be revoked."],
    ["/users", "邀请已被接受，无法撤销", "This invitation was already accepted and can’t be revoked."],
  ]) {
    if (path === "/users") await browser("set", "viewport", "1440", "900");
    await browser("open", server.url.origin + path);
    if (path === "/users") {
      await browser("wait", '[role=tab][id$="-tab-invitations"]');
      await browser("click", '[role=tab][id$="-tab-invitations"]');
    }
    await browser("wait", ".ant-table-row button.ant-btn-link");
    await browser("eval", "[...document.querySelectorAll('.ant-table-row button.ant-btn-link')].at(-1).click()");
    await browser("wait", ".ant-modal .ant-btn-primary");
    await ready();
    await browser("click", ".ant-modal .ant-btn-primary");
    await see(zh);
    await wait("!document.querySelector('.ant-modal .ant-btn-loading')");
    await checkTrace();
    await change("en-US");
    await see(en);
    await see(trace);
    await fits();
    assert.equal(await evaluate("document.querySelector('.ant-modal .ant-btn-primary').disabled"), true);
    await change("zh-CN");
    await see(zh);
  }
  await browser("open", server.url.origin + "/enterprise-directories");
  await see("导入快照");
  await browser("find", "role", "button", "click", "--name", "导入快照", "--exact");
  await wait("!!document.querySelector('#directory-file')");
  await ready();
  await browser("eval", `(() => {
    const input = document.querySelector("#directory-file"), files = new DataTransfer();
    files.items.add(new File(["x".repeat(2097153)], "oversized.json"));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await see("目录快照不能超过 2 MiB");
  await browser("fill", ".ant-drawer textarea", '{"revision":2}');
  await wait("!!document.querySelector('.ant-drawer .ant-btn-primary:not(:disabled)')");
  await ready();
  await browser("click", ".ant-drawer .ant-btn-primary");
  await see("目录快照不能超过 3 MiB");
  await checkTrace();
  await change("en-US");
  await see("The directory snapshot must not exceed 3 MiB.");
  await see(trace);
  assert.equal(await evaluate("document.querySelector('.ant-drawer textarea').value"), '{"revision":2}');
  await fits();

  signedIn = false;
  await browser("set", "viewport", "375", "812");
  await browser("open", server.url.origin);
  await browser("wait", ".login-submit");
  await browser("fill", "input[type=email]", actor.email);
  await browser("fill", "input[type=password]", "fixture-password");
  await browser("click", ".login-submit");
  await see("up to 7 accounts");
  await change("zh-CN");
  await see("最多保留 7 个账号");
  assert.equal(await evaluate("document.querySelector('input[type=password]').value"), "fixture-password");
  assert.equal(await evaluate("document.body.innerText.includes('private-marker')"), false);
  await fits();

  loginUnavailable = true;
  await browser("click", ".login-submit");
  await see("服务内部错误");
  await checkTrace();
  const loginTrace = trace;
  await browser("set", "viewport", "1440", "900");
  await change("en-US");
  await see("Internal server error");
  await see(loginTrace);
  assert.equal(await evaluate("document.querySelector('input[type=password]').value"), "fixture-password");
  assert.equal(await evaluate("document.body.innerText.includes('private-marker')"), false);
  await fits();
  assert.deepEqual(writes, ["/api/invitations/preview", "/api/invitations/preview", "/api/invitations/accept",
    "/api/invitations/preview", "/api/invitations/accept",
    "/api/organizations/org/invitations/pending", "/api/invitations/pending",
    "/api/enterprise-directories/dir/snapshot", "/api/auth/sign-in/email", "/api/auth/sign-in/email"]);
  console.log("Identity errors passed for invitations, both revoke dialogs, directory import, login capacity and login trace.");
} catch (error) {
  console.error((await browser("snapshot")).slice(-1300), writes);
  throw error;
} finally {
  await browser("close");
  server.stop(true);
}
