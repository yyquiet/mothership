// Run after build:web with bun app/web/src/__tests__/permissions.browser.mjs
import { success, failure } from "./api-fixture.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const session = "console-permissions-" + crypto.randomUUID();
const browser = async (...args) => (await execute("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30_000 })).stdout.trim();
const wait = text => browser("wait", "--text", text);
const check = async expression => assert.equal(await browser("eval", expression), "true", expression);
// 授权预览返回后按钮仍可能正在切换加载状态；抽屉移动时也不能按旧坐标点击。
const ready = () => browser("wait", "--fn", `!document.querySelector('.ant-btn-loading, .ant-drawer-content-wrapper[class*=motion]') &&
  !document.getAnimations().some(a => a.playState === 'running')`);
async function click(name) {
  await ready();
  await browser("find", "role", "button", "click", "--name", name, "--exact");
}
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
let schedulerOffline = false;
const schedule = { id: "daily", key: "daily", title: "每日汇总", owner: "报表", source: "extension", ownerId: "reports", version: "1.0.0",
  revision: 7, enabled: true, cron: "0 2 * * *", timeoutSeconds: 60, next: null, active: null, last: null,
  defaults: { enabled: true, cron: "0 2 * * *", timeoutSeconds: 60 }, overrides: { enabled: null, cron: null, timeoutSeconds: null } };
const pools = "/api/workspace-resources/pools", poolWrites = [];
let pool;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/health") return Response.json({});
  if (path === "/api/me") return success(account);
  if (path === "/api/console-extensions/appearance") return success(null);
  if (path === "/api/console-extensions/catalog") return success([]);
  if (path === "/api/account-sessions") return success([reader, manager].map(user => ({ ...user, id: user.userId })));
  if (path === "/api/account-sessions/manager/activate") { account = manager; return success({ ok: true }); }
  if (path === "/api/organizations") return success([{ ...organizations[0], memberId: member.id,
    permissions: account === reader ? { "member.read": "organization" } : manager.permissions }]);
  if (account === reader && path === "/api/organizations/a/members") return success([member]);
  if (account === manager && path === "/api/skills") return success([skill]);
  if (account === manager && path === "/api/grant-subjects") return success({ users, organizations });
  if (account === manager && path === "/api/skills/skill/impact") { previews.push(await request.json()); return success([]); }
  if (account === manager && path === "/api/skills/skill/organizations" && request.method === "PATCH") {
    const patch = await request.json();
    saves.push(patch);
    skill = { ...skill, ...patch, revision: skill.revision + 1 };
    return success(skill);
  }
  if (account === manager) {
    if (path === "/api/scheduler/status") return schedulerOffline ? failure(503, "UNAVAILABLE", "暂时无法读取状态") : success({ enabled: true });
    if (path === "/api/scheduler/tasks") return success({ tasks: [schedule], unavailable: ["sync-test"], failed: 0, success: 0 });
    if (path === "/api/scheduler/tasks/daily/run" && request.method === "POST") {
      writes.set("run", await request.json());
      return failure(409, "CONFLICT", "任务已变更，请刷新后重试");
    }
    if (path === pools && request.method === "GET") return success(pool ? [pool] : []);
    if (path === pools && request.method === "POST" || path === pools + "/test" && request.method === "PATCH") {
      const values = await request.json();
      poolWrites.push([request.method, values.name]);
      pool = { ...pool, id: "test", active: true, nodeCount: 0, availableNodeCount: 0, ...values };
      return success(pool, { status: request.method === "POST" ? 201 : 200 });
    }
    if (path === pools + "/test" && request.method === "DELETE") {
      poolWrites.push(["DELETE", pool.name]);
      pool = undefined;
      return success(null);
    }
    if (path === "/api/users" && manager.permissions["user.read"]) return success([{ ...member, roleName: "自定义系统角色", organizations: [], createdAt: "2026-12-12", updatedAt: "2026-12-12", canSuspend: false }]);
    if (path === `/api/users/${member.id}/enterprise-groups` && request.method === "GET" && manager.permissions["user.read"]) return success([]);
    if (path === "/api/knowledge/service") return success({ configured: true, state: "ready" });
    if (path === "/api/mcp/runtime-summary") return success([]);
    for (const page of additional) {
      const base = page === "models" ? "/api/model-gateway/models" : "/api/" + page;
      const entry = { ...skill, id: page, name: "受控资源 " + page, grantRevision: 8, alias: "model", config: { protocol: "openai" } };
      if (path === base) return success(page === "models" ? { configured: true, models: [{ ...entry, extensionIds: ["guide", "legacy"] }],
        extensions: [
          { id: "guide", key: "使用指南", active: true, installed: true, installationRevision: 3 },
          { id: "legacy", key: "旧扩展", active: false, installed: false, installationRevision: 5 },
        ], organizations } : [entry]);
      if (path === base + "/" + page + "/grant-check" && ["agents", "plugins"].includes(page))
        return success({ dependencyWarnings: ["依赖知识库仅授权组织甲"] });
      if (path === base + "/" + page + "/organizations") {
        writes.set(page, { method: request.method, body: await request.json() });
        return success(entry);
      }
    }
  }
  if (path.startsWith("/api/")) {
    forbidden.push(path);
    return failure(403, "PERMISSION_DENIED", "unexpected " + path);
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
  await browser("wait", ".ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) .account-option");
  await browser("find", "text", "授权账号", "click", "--exact");
  await wait("知识整理");
  await check('!/(上传覆盖|成员管理|只读审计员)/.test(document.body.innerText)');
  for (const width of [1440, 320]) {
    await browser("set", "viewport", String(width), width === 320 ? "720" : "900");
    await click("授权");
    await wait("张三 · zhang@example.test");
    await ready();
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
    await ready();
    if (page === "models") await wait("旧扩展（历史授权）");
    await browser("find", "text", "全部启用组织", "click", "--exact");
    await click("保存授权");
    if (["agents", "plugins"].includes(page)) {
      await wait("依赖知识库仅授权组织甲");
      assert(!writes.has(page));
      await click("确认调整授权");
    }
    await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
    assert.deepEqual(writes.get(page), { method: "PATCH",
      body: { organizationIds: null, userIds: ["u"], ...(page === "models" ? { grantRevision: 8 } : { revision: 4 }) } });
  }
  manager.permissions = { "scheduler.read": "all" };
  schedulerOffline = true;
  await browser("open", server.url.origin + "/scheduler");
  await wait("无法加载调度中心");
  schedulerOffline = false;
  await click("重 试");
  await wait("每日汇总");
  await wait("部分扩展的任务未注册");
  await check(`!Array.from(document.querySelectorAll('button')).some(b => ['执行','设置'].includes(b.innerText.replaceAll(' ','')))`);
  manager.permissions["scheduler.run"] = manager.permissions["scheduler.manage"] = "all";
  await browser("reload");
  await wait("每日汇总");
  await click("执行");
  await wait("立即执行「每日汇总」？");
  schedule.revision++;
  await ready();
  await browser("click", ".ant-modal-confirm-btns .ant-btn-primary");
  await wait("任务已变更，请刷新后重试");
  assert.deepEqual(writes.get("run"), { revision: 7 });
  // 通过浏览器恢复可见事件触发同一个状态查询，无需等待一分钟的轮询周期。
  for (const width of [1280, 390]) {
    await browser("set", "viewport", String(width), width === 390 ? "844" : "720");
    if (width === 1280) await click("设置");
    await wait("任务设置 · 每日汇总");
    await ready();
    const cron = width === 390 ? "0 4 * * *" : "0 3 * * *";
    await browser("fill", ".ant-drawer #cron", cron);
    schedulerOffline = true;
    await browser("eval", 'document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))');
    await browser("wait", "--fn", 'document.body.innerText.includes("调度状态刷新失败")');
    await check(`document.querySelector('.ant-drawer #cron')?.value === '${cron}'`);
    schedulerOffline = false;
    await browser("eval", 'document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))');
    await browser("wait", "--fn", '!document.body.innerText.includes("调度状态刷新失败")');
    await check(`document.querySelector('.ant-drawer #cron')?.value === '${cron}'`);
    await check("document.documentElement.scrollWidth <= innerWidth");
  }
  await browser("set", "viewport", "1280", "720");
  manager.permissions = { "user.read": "all" };
  await browser("open", server.url.origin + "/users");
  await wait("自定义系统角色");
  await check('!/(邀请注册|修改角色|停用|邀请记录)/.test(document.body.innerText)');
  await click("查看成员甲的用户详情");
  await wait("用户详情");
  await check('!/(邀请加入组织|停用用户|不能停用)/.test(document.body.innerText)');
  manager.permissions = { "pool.read": "all", "pool.manage": "all" };
  await browser("open", server.url.origin + "/runtime");
  await wait("新建资源池");
  for (const [action, name] of [["新建资源池", "临时工作台池"], ["修改", "备用工作台池"]]) {
    await click(action);
    await wait("资源池名称");
    await ready();
    await browser("fill", ".ant-drawer #name", name);
    await browser("click", ".ant-drawer-footer button.ant-btn-primary");
    await wait(name);
    await browser("wait", "--fn", "!document.querySelector('.ant-drawer #name')");
  }
  await click("移除");
  await wait("移除资源");
  await ready();
  await browser("click", ".ant-modal-footer button:last-child");
  await browser("wait", "--fn", "!document.body.innerText.includes('备用工作台池')");
  assert.deepEqual(poolWrites, [["POST", "临时工作台池"], ["PATCH", "备用工作台池"], ["DELETE", "备用工作台池"]]);
  assert.deepEqual(forbidden, []);
  console.log("PASS read-only membership, account switch, desktop/mobile mixed grant revocation, six grant contracts, scheduler draft recovery, workspace pool CRUD and request boundaries");
} catch (error) {
  console.error(await browser("snapshot"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
