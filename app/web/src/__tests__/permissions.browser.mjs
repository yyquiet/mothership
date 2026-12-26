// Run after build:web with bun app/web/src/__tests__/permissions.browser.mjs
import { illustrated, standard } from "./theme-fixture.ts";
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
  !document.getAnimations().some(a => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)`);
async function click(name) {
  await ready();
  if (name === "授权" && await browser("eval", '!!document.querySelector(".ms-resource-browser")') === "true") {
    if (await browser("eval", '!document.querySelector(".ms-resource-inspector")') === "true")
      await browser("click", ".ms-resource-row-button");
    name = "管理授权";
  }
  if (name === "确认调整授权") {
    // The outgoing spinner can briefly prefix the accessible name after the mutation settles.
    await check('document.querySelector(".ms-grant-footer-action")?.innerText.includes("确认调整授权")');
    await browser("click", ".ms-grant-footer-action");
    return;
  }
  await browser("find", "role", "button", "click", "--name", name, "--exact");
}
const reader = { userId: "reader", name: "审计账号", email: "audit@example.test", permissions: {} };
const manager = { userId: "manager", name: "授权账号", email: "owner@example.test", permissions: { "skill.read": "all", "skill.grant": "all" } };
const member = { id: "local", name: "成员甲", active: true, email: reader.email, role: "auditor", roleName: "只读审计员" };
let theme = null;
let organizationReads = 0, organizationFailure = false;
const catalogReads = new Map(), grantAttempts = [];
let pluginRevision = 4;
const organizations = [{ id: "a", name: "组织甲", active: true }, { id: "b", name: "组织乙", active: true }];
const users = [{ id: "u", name: "张三", email: "zhang@example.test", active: true }];
const searchId = "10000000-0000-4000-8000-000000000042";
users.push({ id: searchId, name: "River", email: "river@example.test", active: true });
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
let modelGrantRevision = 8, modelListUnavailable = false, mcpRevision = 4;
let denySkillWrite = false, summaryUnavailable = false;
let mcpReadFailure;
const rejectedSkills = [];
manager.permissions["model.test"] = "all";
const backgroundRefresh = Promise.withResolvers();
const retryStarted = Promise.withResolvers();
let catalogResponse = Promise.withResolvers();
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
  if (path === "/api/console-extensions/theme" && request.method === "GET")
    return success({ defaultKey: null, selectedKey: null, choices: [], theme });
  if (path === "/api/console-extensions/catalog") return success([]);
  if (path === "/api/account-sessions") return success([reader, manager].map(user => ({ ...user, id: user.userId })));
  if (path === "/api/account-sessions/manager/activate") { account = manager; return success({ ok: true }); }
  if (path === "/api/organizations") {
    organizationReads++;
    if (organizationFailure) return failure(503, "UNAVAILABLE", "Directory unavailable");
    return success([{ ...organizations[0], memberId: member.id,
      permissions: account === reader ? { "member.read": "organization" } : manager.permissions }]);
  }
  if (account === reader && path === "/api/organizations/a/members") return success([member]);
  if (account === manager && path === "/api/skills") return success([skill]);
  if (account === manager && path === "/api/grant-subjects") return success({ users, organizations });
  if (account === manager && path === "/api/skills/skill/impact") { previews.push(await request.json()); return success([]); }
  if (account === manager && path === "/api/skills/skill/organizations" && request.method === "PATCH") {
    const patch = await request.json();
    if (denySkillWrite) {
      rejectedSkills.push(patch);
      return failure(403, "PERMISSION_DENIED", "Denied");
    }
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
    if (path === "/api/mcp/runtime-summary") return summaryUnavailable ? failure(503, "UNAVAILABLE", "Summary unavailable")
      : success([{ versionId: "mcp-live", sessions: 0, state: "failed" }]);
    for (const page of additional) {
      const base = page === "models" ? "/api/model-gateway/models" : "/api/" + page;
      const entry = { ...skill, id: page, name: "受控资源 " + page, grantRevision: modelGrantRevision,
        revision: page === "mcp" ? mcpRevision : page === "plugins" ? pluginRevision : 4,
        organizationIds: (page === "models" && modelGrantRevision > 8 || page === "mcp" && mcpRevision > 4 || page === "plugins" && pluginRevision > 4) ? ["b"] : skill.organizationIds,
        alias: "model", config: { protocol: "openai" } };
      if (page === "mcp") Object.assign(entry, { currentVersionId: "mcp-live",
        versions: [{ id: "mcp-live", number: 1, definition: { transport: "http", tools: [] } }] });
      if (path === base) catalogReads.set(page, (catalogReads.get(page) ?? 0) + 1);
      if (path === base && page === "mcp" && mcpReadFailure)
        return failure(mcpReadFailure, mcpReadFailure === 403 ? "PERMISSION_DENIED" : "UNAVAILABLE", "Catalog unavailable");
      if (path === base && page === "models" && modelGrantRevision > 8) {
        if (modelListUnavailable) {
          backgroundRefresh.resolve();
          await catalogResponse.promise;
          return failure(503, "UNAVAILABLE", "Catalog unavailable");
        }
        retryStarted.resolve();
        await catalogResponse.promise;
      }
      if (path === base) return success(page === "models" ? { configured: true, models: [{ ...entry, extensionIds: ["guide", "legacy"] }],
        extensions: [
          { id: "guide", key: "使用指南", active: true, installed: true, installationRevision: 3 },
          { id: "legacy", key: "旧扩展", active: false, installed: false, installationRevision: 5 },
        ], organizations } : [entry]);
      if (path === base + "/" + page + "/grant-check" && ["agents", "plugins"].includes(page))
        return success({ dependencyWarnings: ["依赖知识库仅授权组织甲"] });
      if (path === base + "/" + page + "/organizations") {
        const body = await request.json();
        grantAttempts.push({ page, body });
        if (page === "models" && body.grantRevision !== modelGrantRevision) {
          return failure(409, "MODEL_GRANT_CHANGED", "Model grants changed");
        }
        if ((page === "mcp" && body.revision !== mcpRevision) || (page === "plugins" && body.revision !== pluginRevision))
          return failure(409, "PUBLICATION_STALE_REVISION", "Resource changed");
        writes.set(page, { method: request.method, body });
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
  await browser("set", "media", "light", "reduced-motion");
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
  const repeated = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  organizations.push(...repeated.map(id => ({ id, name: "研发部", active: true })));
  organizations.push(...Array.from({ length: 12 }, (_, i) => ({ id: `dept-${i}`, name: `Team ${i}`, active: true })));
  skill = { ...skill, organizationIds: repeated };
  await browser("reload");
  await wait("知识整理");
  for (const width of [1440, 320]) {
    await browser("set", "viewport", String(width), width === 320 ? "720" : "900");
    await click("授权");
    await wait("张三 · zhang@example.test");
    await ready();
    if (width === 1440) {
      const switchTheme = async next => {
        theme = next;
        await browser("eval", 'window.dispatchEvent(new Event("mothership:appearance-change"))');
        await browser("wait", "--fn", `getComputedStyle(document.documentElement).getPropertyValue("--ms-brand").trim() === "${(next ?? standard).light.brand}"`);
      };
      // A failed shell refetch with cached organizations must not retry when the theme changes.
      organizationFailure = true;
      const before = organizationReads;
      await browser("eval", 'window.dispatchEvent(new Event("visibilitychange"))');
      await browser("wait", "--fn", 'performance.getEntriesByType("resource").some(e => e.name.endsWith("/api/organizations") && e.responseStatus === 503)');
      const checkbox = '.ms-grant-choice input[value="dept-11"]';
      await switchTheme(illustrated);
      await browser("wait", checkbox);
      await browser("focus", checkbox);
      await switchTheme(null);
      await check(`document.activeElement?.matches('${checkbox}')`);
      assert.equal(organizationReads, before + 1);
      organizationFailure = false;
      await switchTheme(illustrated);
      await browser("wait", "--fn", `(() => {
        const target = document.activeElement;
        if (!target?.matches('${checkbox}')) return false;
        const item = target.getBoundingClientRect(), list = target.closest(".ms-grant-choices").getBoundingClientRect();
        return item.top >= Math.max(0, list.top) && item.bottom <= Math.min(innerHeight, list.bottom);
      })()`);
      await switchTheme(null);
      await check(`document.activeElement?.matches('${checkbox}')`);
      await switchTheme(illustrated);
      await browser("wait", "#resource-grant-users[type=search]");
      await browser("fill", "#resource-grant-users", searchId);
      await browser("wait", "--fn", `document.querySelector('#resource-grant-users').closest('.ms-grant-picker').querySelector('.ms-grant-choices').innerText.trim() === "River · river@example.test"`);
      await switchTheme(null);
      await check(`document.querySelector('#resource-grant-users').value === "${searchId}" &&
        document.querySelector('#resource-grant-users').closest('.ms-grant-picker').querySelector('.ms-grant-choices').innerText.trim() === "River · river@example.test"`);
      await browser("click", '.ms-grant-picker:has(#resource-grant-users) [aria-label="清除搜索"]');
      await browser("wait", '.ms-grant-choice input[value="u"]');
      await ready();
    }
    const labels = JSON.stringify(repeated.map(id => "研发部 · " + id));
    await check(`${labels}.every(text => {
      const label = [...document.querySelectorAll(".ms-grant-choice-name")].find(el => el.textContent === text);
      const box = label?.closest(".ms-grant-choice");
      return box?.querySelector("input").checked && box.scrollWidth <= box.clientWidth + 1;
    })`);
    const revoke = width === 1440 ? "u" : repeated[0];
    const target = `.ms-grant-choice:has(input[value="${revoke}"]) .ms-grant-choice-name`;
    await browser("eval", `document.querySelector('${target}').scrollIntoView({ block: "center" })`);
    await ready();
    await browser("click", target);
    await click("保存授权");
    await wait("确认收窄授权");
    await wait(width === 1440 ? "撤销个人授权" : "撤销组织授权");
    await check("document.documentElement.scrollWidth <= document.documentElement.clientWidth");
    await check("document.querySelector('.ant-drawer-body').scrollWidth <= document.querySelector('.ant-drawer-body').clientWidth");
    for (const [locale, title] of [["en-US", "Confirm reduced access"], ["zh-CN", "确认收窄授权"]]) {
      await browser("eval", `localStorage.setItem("mothership:language", "${locale}"); window.dispatchEvent(new StorageEvent("storage", {key:"mothership:language"}))`);
      await wait(title);
      await check(`document.querySelector(".ms-grant-review").innerText.includes("研发部 · ${repeated[1]}")`);
      await check(`document.querySelector("${width === 1440 ? ".ms-grant-review" : ".ms-grant-changes"}").innerText.includes("研发部 · ${repeated[0]}")`);
    }
    assert.equal(previews.length, saves.length + 1);
    await click("确认调整授权");
    await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
    if (width === 1440) {
      assert.deepEqual(saves[0], { revision: 2, organizationIds: repeated, userIds: [] });
      skill = { ...skill, userIds: ["u"] };
      await browser("reload");
      await wait("知识整理");
    } else assert.deepEqual(saves[1], { revision: 3, organizationIds: [repeated[1]], userIds: ["u"] });
  }
  await click("授权");
  await wait("张三 · zhang@example.test");
  await ready();
  await browser("click", '#resource-grant-mode input[value="none"]');
  await click("保存授权");
  await wait("确认收窄授权");
  denySkillWrite = true;
  const beforeDenial = organizationReads;
  await click("确认调整授权");
  await browser("wait", ".ms-organization-grant .ant-alert-error");
  await ready();
  assert(organizationReads > beforeDenial, "an access denial rechecks the current account");
  await check('document.querySelector("#resource-grant-mode input[value=none]")?.checked && !!document.querySelector(".ms-grant-review")');
  assert.deepEqual(rejectedSkills, [{ revision: 4, organizationIds: [], userIds: ["u"] }]);
  assert.equal(saves.length, 2);
  denySkillWrite = false;
  await click("确认调整授权");
  await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
  assert.deepEqual(saves[2], { revision: 4, organizationIds: [], userIds: ["u"] });
  organizations.splice(2);
  assert.deepEqual(previews, saves);
  await browser("set", "viewport", "1280", "720");
  const modelActionsAvailable = '["管理授权", "测试连接"].every(name => Array.from(document.querySelectorAll(".ms-resource-inspector button")).some(b => b.textContent.trim() === name && !b.disabled))';
  for (const page of additional) {
    await browser("open", server.url.origin + "/" + page);
    await wait("受控资源 " + page);
    if (page === "mcp") {
      await wait("连接异常");
      await browser("click", ".ms-toolbar .ant-select");
      // The virtual list clips the last options until keyboard navigation scrolls them into view.
      await browser("wait", ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item");
      await browser("press", "ArrowUp");
      await browser("press", "ArrowUp");
      await browser("wait", '.ant-select-item-option-active[title="连接异常"]');
      await browser("press", "Enter");
      await ready();
      await check('document.querySelector(".ms-toolbar .ant-select").innerText.includes("连接异常")');
      summaryUnavailable = true;
      await browser("eval", 'window.dispatchEvent(new Event("visibilitychange"))');
      await browser("wait", ".ms-page .ant-alert-warning");
      await check('document.querySelector(".ms-resource-row")?.innerText.includes("连接异常")');
      summaryUnavailable = false;
    }
    await click("授权");
    await wait("张三 · zhang@example.test");
    await ready();
    if (page === "models") {
      await wait("旧扩展（历史授权）");
      modelGrantRevision++; // Another administrator changes the grant while this drawer is open.
      modelListUnavailable = true;
    } else if (page === "mcp") mcpRevision++;
    else if (page === "plugins") pluginRevision++;
    const attemptsBefore = grantAttempts.length;
    await browser("find", "text", "全部启用组织", "click", "--exact");
    if (page === "mcp") {
      // A denied list refresh must hide cached data, but never remount the grant editor on a newer revision.
      for (mcpReadFailure of [403, 503, undefined]) {
        const previous = await browser("eval", 'performance.getEntriesByType("resource").filter(e => e.name.endsWith("/api/mcp")).length');
        await browser("eval", 'window.dispatchEvent(new Event("visibilitychange"))');
        await browser("wait", "--fn", `performance.getEntriesByType("resource").filter(e => e.name.endsWith("/api/mcp")).length > ${previous}`);
        if (mcpReadFailure) {
          await browser("wait", ".ms-page .ant-alert-error");
          await check('!!document.querySelector(".ms-organization-grant .ant-alert-error") && !document.querySelector("#resource-grant-users") && !document.body.innerText.includes("受控资源 mcp")');
        }
        assert.equal(grantAttempts.length, attemptsBefore);
      }
      await browser("wait", "#resource-grant-users");
      await check('document.querySelector("#resource-grant-mode input[value=all]")?.checked');
    }
    const readsBeforeConflict = catalogReads.get(page);
    await click("保存授权");
    if (page === "plugins") {
      await wait("依赖知识库仅授权组织甲");
      await click("确认调整授权");
    }
    if (page === "models" || page === "mcp" || page === "plugins") {
      await wait("当前授权未保存");
      await ready();
      await check('!document.querySelector(".ms-grant-footer-action").disabled && !document.querySelector(".ant-drawer-footer button:not(.ant-btn-primary)").disabled && !document.querySelector(".ms-grant-current-scope").innerText.includes("组织乙")');
      assert.equal(catalogReads.get(page), readsBeforeConflict, "409 must not refetch the catalog or borrow a newer revision");
      assert.deepEqual(grantAttempts.slice(attemptsBefore), [{ page, body: { organizationIds: null, userIds: ["u"],
        ...(page === "models" ? { grantRevision: 8 } : { revision: 4 }) } }]);
      assert(!writes.has(page));
      await browser("click", ".ant-drawer-footer button:not(.ant-btn-primary)");
      await browser("wait", ".ant-modal:not([class*=zoom]) .ant-btn-dangerous");
      await click("放弃修改");
      await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
      if (page !== "plugins") {
        assert.equal(catalogReads.get(page), readsBeforeConflict);
        // The existing visibility refresh obtains the latest revision independently of the rejected edit.
        await browser("eval", 'window.dispatchEvent(new Event("visibilitychange"))');
      }
      if (page === "models") {
        await Promise.race([backgroundRefresh.promise, Bun.sleep(5000).then(() => assert.fail("Missing background refresh"))]);
        await check(modelActionsAvailable);
        catalogResponse.resolve();
        await wait("加载模型失败");
        await check(modelActionsAvailable);
        const readsWithError = catalogReads.get(page);
        theme = illustrated;
        await browser("eval", 'window.dispatchEvent(new Event("mothership:appearance-change"))');
        await browser("wait", ".ms-resource-row-button[aria-current=true]");
        await check('["管理授权", "测试连接"].every(name => [...document.querySelectorAll(".ms-resource-inspector button")].some(button => !button.disabled && button.innerText.includes(name)))');
        theme = null;
        await browser("eval", 'window.dispatchEvent(new Event("mothership:appearance-change"))');
        await browser("wait", "--fn", modelActionsAvailable);
        assert.equal(catalogReads.get(page), readsWithError);
        modelListUnavailable = false;
        catalogResponse = Promise.withResolvers();
        await browser("click", ".gateway-stack .ant-alert button");
        await Promise.race([retryStarted.promise, Bun.sleep(5000).then(() => assert.fail("Missing catalog retry"))]);
        await check(modelActionsAvailable);
        catalogResponse.resolve();
        await browser("wait", "--fn", "!document.querySelector('.gateway-stack .ant-alert-error') && " + modelActionsAvailable);
      }
      await click("授权");
      await wait("张三 · zhang@example.test");
      await ready();
      await check('document.querySelector(".ms-grant-current-scope").innerText.includes("组织乙")');
      if (page === "plugins") assert.equal(catalogReads.get(page), readsBeforeConflict + 1);
      await browser("find", "text", "全部启用组织", "click", "--exact");
      await click("保存授权");
    }
    if (["agents", "plugins"].includes(page)) {
      await wait("依赖知识库仅授权组织甲");
      assert(!writes.has(page));
      await click("确认调整授权");
    }
    await browser("wait", "--fn", "!document.querySelector('#resource-grant-users')");
    assert.deepEqual(writes.get(page), { method: "PATCH",
      body: { organizationIds: null, userIds: ["u"], ...(page === "models" ? { grantRevision: 9 } : { revision: ["mcp", "plugins"].includes(page) ? 5 : 4 }) } });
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
  catalogResponse.resolve();
  await browser("close").catch(() => {});
  server.stop(true);
}
