// Run after build:web. Exercise persisted language and live changes against built-in business pages.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { failure, page, success } from "./api-fixture.ts";

const execute = promisify(execFile);
const session = "business-i18n-" + crypto.randomUUID();
const browser = async (...args) => (await execute("agent-browser", ["--session", session, ...args], { timeout: 30000 })).stdout.trim();
const evaluate = async expression => JSON.parse(await browser("--json", "eval", expression)).data.result;
const wait = expression => browser("wait", "--fn", expression);
const see = text => wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
const ready = () => wait("!document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)");
async function clickButton(name) {
  await ready();
  await browser("find", "role", "button", "click", "--name", name, "--exact");
}

const permissions = { "member.read": "all", "scheduler.read": "all", "agent.read": "all", "agent.write": "all", "mcp.read": "all",
  "mcp.write": "all", "plugin.read": "all", "plugin.review": "all", "skill.read": "all" };
const actor = { userId: "admin", name: "Ada", email: "admin@example.test", platformRoles: [], permissions };
const task = { id: "task-id", key: "daily", title: "Daily report", source: "extension", owner: "Reports", ownerId: "reports",
  version: "1.0.0", enabled: true, revision: 1, cron: "0 2 * * *", timeoutSeconds: 60, next: null, active: null, last: null };
const service = { id: "service-id", key: "ledger", name: "Accounting", enabled: false, revision: 1,
  versions: [], draft: null, currentVersionId: null, organizationIds: [], userIds: [] };
const writes = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const { pathname } = new URL(request.url);
  if (request.method !== "GET") writes.push(pathname);
  switch (pathname) {
    case "/health": return Response.json({});
    case "/api/console-extensions/appearance": return success(null);
    case "/api/me": return success(actor);
    case "/api/account-sessions": return success([{ ...actor, id: actor.userId }]);
    case "/api/organizations": return success([{ id: "org", name: "Team", memberId: "member", active: true, permissions,
      role: "admin", roleName: "组织管理员" }]);
    case "/api/organizations/org/members": return success([
      { id: "member", name: "Ada", active: true, role: "admin", roleName: "组织管理员" },
      { id: "custom", name: "Lin", active: true, role: "reviewer", roleName: "审阅员" },
    ]);
    case "/api/scheduler/runs": {
      const run = { ...task, taskId: task.id, trigger: "scheduled", actorId: null, scheduledAt: "2026-01-01T00:00:00Z",
        startedAt: null, finishedAt: null, status: "skipped" };
      return page([
        { ...run, id: "run-current", reasonCode: "SCHEDULER_TASK_BUSY", reason: "Scheduler busy" },
        { ...run, id: "run-legacy", reason: "Legacy scheduler note" },
      ], { page: 1, pageSize: 20, total: 2 });
    }
    case "/api/scheduler/status": return success({ enabled: true });
    case "/api/scheduler/tasks": return success({ tasks: [task], unavailable: [], failed: 0, success: 0 });
    case "/api/mcp": return success([service]);
    case "/api/skills": return success([{ id: "demo", key: "demo", name: "Demo", enabled: true, organizationIds: [],
      userIds: [], currentVersionId: "v1", versions: [{ id: "v1", number: 1, definition: { format: 1, name: "demo",
        description: "Demo", files: ["SKILL.md", "a.txt", "中文.txt"].map(path => ({ path, size: 2 })) } }] }]);
    case "/api/skills/demo/versions/v1/file": return new Response("hi");
    case "/api/plugins/submissions": return failure(403, "ADMIN_REQUIRED", "没有操作权限");
    case "/api/console-extensions/catalog":
    case "/api/agents":
    case "/api/mcp/runtime-summary":
    case "/api/plugins": return success([]);
  }
  if (pathname.startsWith("/api/")) return failure(404, "NOT_FOUND", "Unexpected request");
  return new Response(Bun.file(resolve("app/web/dist", pathname.startsWith("/assets/") ? pathname.slice(1) : "index.html")));
} });

// A same-origin second tab delivers a real storage event without closing the first tab's form.
async function changeLanguage(code) {
  await browser("tab", "new", server.url.origin + "/health");
  await browser("eval", `localStorage.setItem('mothership:language', ${JSON.stringify(code)})`);
  await browser("tab", "close");
  await browser("tab", "t1");
  await wait(`document.documentElement.lang === ${JSON.stringify(code)}`);
}
async function statusOptions(label) {
  await browser("click", `[aria-label="${label}"]`);
  await browser("wait", ".ant-select-item-option-content");
  const values = await evaluate("[...document.querySelectorAll('.ant-select-item-option-content')].map(el => el.innerText)");
  await browser("click", ".ms-page .ant-table");
  await wait("!document.querySelector('.ms-toolbar [aria-expanded=true]')");
  return values;
}

try {
  await browser("set", "viewport", "1440", "900");
  await browser("open", server.url.origin + "/health");
  await browser("eval", "localStorage.setItem('mothership:language', 'en-US')");
  await browser("open", server.url.origin + "/scheduler");
  await see("Timeout: 60 seconds");
  assert.deepEqual(await statusOptions("Run status"), ["Running", "Stopping", "Succeeded", "Failed", "Cancelled", "Timed out", "Skipped", "Interrupted"]);
  await changeLanguage("zh-CN");
  await see("超时 60 秒");
  assert.deepEqual(await statusOptions("执行状态"), ["执行中", "停止中", "成功", "失败", "已取消", "超时", "已跳过", "已中断"]);

  await changeLanguage("en-US");
  await ready();
  await browser("find", "role", "tab", "click", "--name", "Run history", "--exact");
  await see("This task is already running.");
  await see("Legacy scheduler note");
  await ready();
  await browser("scrollintoview", ".ms-failure-details summary");
  await browser("click", ".ms-failure-details summary");
  await see("Scheduler busy");
  await changeLanguage("zh-CN");
  await see("同一任务正在执行");
  await see("Legacy scheduler note");
  await see("run-current");
  assert.equal(await evaluate("document.querySelector('.ms-failure-details[open]')?.innerText.includes('SCHEDULER_TASK_BUSY')"), true);
  await changeLanguage("en-US");
  await see("This task is already running.");
  assert.deepEqual(writes, []);
  await browser("open", server.url.origin + "/skills");
  await browser("wait", ".skill-name-link");
  await browser("click", ".skill-name-link");
  const searchFiles = ".skill-directory input";
  await browser("wait", searchFiles);
  await ready();
  await browser("fill", searchFiles, ".txt");
  const fileNames = "[...document.querySelectorAll('.skill-tree-name')].map(el => el.textContent).join('|')";
  await wait(`${fileNames} === 'demo|a.txt|中文.txt'`);
  await browser("click", ".skill-tree-name[title='a.txt']");
  await wait("document.querySelector('.skill-file-path')?.textContent === 'a.txt'");
  await changeLanguage("zh-CN");
  await wait(`${fileNames} === 'demo|中文.txt|a.txt'`);
  assert.equal(await browser("get", "value", searchFiles), ".txt");
  assert.equal(await evaluate("document.querySelector('.skill-file-path').textContent"), "a.txt");
  await changeLanguage("en-US");
  await wait(`${fileNames} === 'demo|a.txt|中文.txt'`);
  await browser("open", server.url.origin + "/plugins");
  await see("Could not load submissions");
  await see("You do not have permission to perform this plugin action.");
  await browser("open", server.url.origin + "/mcp");
  await see("Accounting");
  await see("Name / Key");
  const search = 'input[placeholder="Search by name, key or tool"]';
  await browser("fill", search, service.id);
  await see("No matching MCP services");
  await browser("fill", search, service.key);
  await see("Accounting");
  await clickButton("Add MCP");
  await see("Resource key");
  await see("Add header");
  await see("Add URL parameter");

  await browser("open", server.url.origin + "/agents");
  await see("Create Agent");
  await clickButton("Create Agent");
  // The drawer text mounts before the slide-in starts. Wait for a real pointer target.
  await wait(`(() => {
    const button = [...document.querySelectorAll(".ms-work-drawer-footer button")].find(el => el.textContent === "Save draft");
    if (!button || button.disabled) return false;
    const box = button.getBoundingClientRect();
    return box.right <= innerWidth && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })()`);
  await clickButton("Save draft");
  const errors = "[...document.querySelectorAll('.ant-form-item-explain-error')].map(el => el.innerText)";
  await wait(`${errors}.filter(text => text === 'This field is required').length === 3`);
  await changeLanguage("zh-CN");
  await wait(`${errors}.filter(text => text === '此项为必填项').length === 3`);
  assert.equal((await evaluate(errors)).length, 4);
  await browser("set", "media", "dark", "reduced-motion");
  await browser("open", server.url.origin + "/members");
  await see("组织管理员");
  await changeLanguage("en-US");
  await see("Organization Administrator");
  await see("审阅员");
  assert.equal(await evaluate('document.querySelector(".sidebar-brand > span").textContent'), "Enterprise Agent Platform");
  for (const width of [1440, 375]) {
    await browser("set", "viewport", String(width), "812");
    // After the storage tab closes, Chromium can defer media query events on a hidden page.
    await browser("tab", "t1");
    await wait(`innerWidth === ${width} && Boolean(document.querySelector("#console-sidebar-expand")) === ${width <= 1000}`);
    await ready();
    await browser("click", ".organization-selector");
    await wait(`(() => {
      const label = document.querySelector(".organization-popup .organization-option-copy small");
      if (label?.textContent !== "Organization Administrator") return false;
      const box = label.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    })()`);
    await browser("press", "Escape");
    await wait('!document.querySelector(".organization-selector [aria-expanded=true]")');
  }
  assert.deepEqual(writes, []);
  console.log("PASS organization role labels, scheduler filters and history, Skill file sorting, plugin denial, MCP keys and Agent validation across language changes");
} catch (error) {
  console.error(await browser("snapshot"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
