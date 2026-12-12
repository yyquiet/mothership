// Run after build:web with bun app/web/src/__tests__/permissions.browser.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const session = "console-permissions-" + crypto.randomUUID();
const browser = async (...args) => (await execute("agent-browser", ["--session", session, ...args], { timeout: 30_000 })).stdout.trim();
const wait = text => browser("wait", "--text", text);
const check = async expression => assert.equal(await browser("eval", expression), "true", expression);
const click = name => browser("find", "role", "button", "click", "--name", name, "--exact");
const reader = { userId: "reader", name: "审计账号", email: "audit@example.test", permissions: {} };
const manager = { userId: "manager", name: "授权账号", email: "owner@example.test", permissions: { "skill.read": "all", "skill.grant": "all" } };
const member = { id: "local", name: "成员甲", active: true, email: reader.email, role: "auditor", roleName: "只读审计员" };
const organizations = [{ id: "a", name: "组织甲", active: true }, { id: "b", name: "组织乙", active: true }];
const users = [{ id: "u", name: "张三", email: "zhang@example.test", active: true }];
let account = reader;
let skill = { id: "skill", kind: "skill", key: "example", name: "知识整理", enabled: true, revision: 2,
  versions: [], draft: null, currentVersionId: null, organizationIds: ["a", "b"], userIds: ["u"] };
const forbidden = [], saves = [], previews = [];
const additional = ["models", "knowledge", "agents", "plugins", "mcp"];
for (const page of additional) {
  const key = page.replace(/s$/, "");
  manager.permissions[key + ".read"] = manager.permissions[key + ".grant"] = "all";
}
const writes = new Map();
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/health") return Response.json({});
  if (path === "/api/me") return Response.json(account);
  if (path === "/api/account-sessions") return Response.json([reader, manager].map(user => ({ ...user, id: user.userId })));
  if (path === "/api/account-sessions/manager/activate") { account = manager; return Response.json({}); }
  if (path === "/api/organizations") return Response.json([{ ...organizations[0], memberId: member.id,
    permissions: account === reader ? { "member.read": "organization" } : manager.permissions }]);
  if (account === reader && path === "/api/organizations/a/members") return Response.json([member]);
  if (account === manager && path === "/api/skills") return Response.json([skill]);
  if (account === manager && path === "/api/grant-subjects") return Response.json({ users, organizations });
  if (account === manager && path === "/api/skills/skill/impact") { previews.push(await request.json()); return Response.json([]); }
  if (account === manager && path === "/api/skills/skill/organizations" && request.method === "PATCH") {
    const patch = await request.json();
    saves.push(patch);
    skill = { ...skill, ...patch, revision: skill.revision + 1 };
    return Response.json(skill);
  }
  if (account === manager) {
    if (path === "/api/users" && manager.permissions["user.read"]) return Response.json([{ ...member, roleName: "自定义系统角色", organizations: [], createdAt: "2026-12-12", updatedAt: "2026-12-12", canSuspend: false }]);
    if (path === "/api/knowledge/service") return Response.json({ configured: true, state: "ready" });
    if (path === "/api/mcp/runtime-summary") return Response.json([]);
    for (const page of additional) {
      const base = page === "models" ? "/api/model-gateway/models" : "/api/" + page;
      const entry = { ...skill, id: page, name: "受控资源 " + page, grantRevision: 8, alias: "model", config: { protocol: "openai" } };
      if (path === base) return Response.json(page === "models" ? { configured: true, models: [entry], organizations } : [entry]);
      if (path === base + "/" + page + "/grant-check" && ["agents", "plugins"].includes(page))
        return Response.json({ dependencyWarnings: ["依赖知识库仅授权组织甲"] });
      if (path === base + "/" + page + "/organizations") {
        writes.set(page, { method: request.method, body: await request.json() });
        return Response.json(entry);
      }
    }
  }
  if (path.startsWith("/api/")) {
    forbidden.push(path);
    return Response.json({ error: "unexpected " + path }, { status: 403 });
  }
  const asset = Bun.file(resolve("app/web/dist", path.startsWith("/assets/") ? path.slice(1) : "index.html"));
  return new Response(asset);
} });

try {
  await browser("set", "viewport", "1440", "900");
  await browser("open", server.url.origin + "/members");
  await wait("只读审计员");
  await check('!/(邀请成员|修改角色|移出组织|邀请记录|成员工作台)/.test(document.body.innerText)');
  assert.deepEqual(forbidden, []);
  await browser("eval", 'localStorage.setItem("mothership-navigation:manager", JSON.stringify({lastPage:"/skills"}))');
  await click("账号与切换");
  await browser("find", "text", "授权账号", "click", "--exact");
  await wait("知识整理");
  await check('!/(上传覆盖|成员管理|只读审计员)/.test(document.body.innerText)');
  for (const width of [1440, 320]) {
    await browser("set", "viewport", String(width), width === 320 ? "720" : "900");
    await click("授权");
    await wait("张三 · zhang@example.test");
    if (width === 1440) await browser("click", ".ant-select:has(#resource-grant-users) .ant-select-selection-item-remove");
    else await browser("find", "text", "无（默认）", "click", "--exact");
    await click("保存授权");
    await wait("确认收窄授权");
    await wait(width === 1440 ? "撤销个人授权" : "撤销组织授权");
    await check("document.documentElement.scrollWidth <= document.documentElement.clientWidth");
    await check("document.querySelector('.ant-drawer-body').scrollWidth <= document.querySelector('.ant-drawer-body').clientWidth");
    assert.equal(previews.length, saves.length + 1);
    await click("确认调整授权");
    await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
    if (width === 1440) {
      assert.deepEqual(saves[0], { revision: 2, organizationIds: ["a", "b"], userIds: [] });
      skill = { ...skill, userIds: ["u"] };
      await browser("reload");
      await wait("知识整理");
    } else assert.deepEqual(saves[1], { revision: 3, organizationIds: [], userIds: ["u"] });
  }
  assert.deepEqual(previews, saves);
  await browser("set", "viewport", "1280", "720");
  for (const page of additional) {
    await browser("open", server.url.origin + "/" + page);
    await wait("受控资源 " + page);
    await click("授权");
    await wait("张三 · zhang@example.test");
    await browser("find", "text", "全部启用组织", "click", "--exact");
    await click("保存授权");
    if (["agents", "plugins"].includes(page)) {
      await wait("依赖知识库仅授权组织甲");
      assert(!writes.has(page));
      await click("确认调整授权");
    }
    await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
    assert.deepEqual(writes.get(page), { method: page === "knowledge" ? "PUT" : "PATCH",
      body: { organizationIds: null, userIds: ["u"], ...(page === "models" ? { grantRevision: 8 } : { revision: 4 }) } });
  }
  manager.permissions = { "user.read": "all" };
  await browser("open", server.url.origin + "/users");
  await wait("自定义系统角色");
  await check('!/(邀请注册|修改角色|停用|邀请记录)/.test(document.body.innerText)');
  await click("查看成员甲的用户详情");
  await wait("用户详情");
  await check('!/(邀请加入组织|停用用户|不能停用)/.test(document.body.innerText)');
  assert.deepEqual(forbidden, []);
  console.log("PASS read-only membership, account switch, desktop/mobile mixed grant revocation, six grant contracts, dependency alerts and request boundaries");
} catch (error) {
  console.error(await browser("snapshot"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
