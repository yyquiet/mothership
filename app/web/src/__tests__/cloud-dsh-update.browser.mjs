import { success, failure } from "./api-fixture.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const session = "cloud-dsh-update-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
const check = async expression => assert.equal((await browser("eval", expression)).stdout.trim(), "true");
const wait = text => browser("wait", "--text", text);
const click = name => browser("find", "role", "button", "click", "--name", name, "--exact");
const account = { userId: crypto.randomUUID(), name: "云端测试成员", email: "cloud@example.test", permissions: {}, platformRoles: [] };
const organizationId = crypto.randomUUID(), instanceId = crypto.randomUUID(), workspaceId = crypto.randomUUID();
const base = "/api/organizations/" + organizationId;
const updatePath = base + "/sandboxes/" + workspaceId + "/dsh-update";
const device = { id: crypto.randomUUID(), source: "local", name: "测试电脑", targetOS: "linux",
  bindingGeneration: 1, connectionState: "online", dshState: "ready", allowedActions: ["open"] };
const localPath = base + "/workbenches/" + device.id + "/dsh-update";
const oldHash = "f123f1" + "0".repeat(58), nextHash = "f1a3e1" + "0".repeat(58);
const workspace = { id: workspaceId, memberId: account.userId, state: "ready", operation: null, error: null,
  retained: false, persistent: true, updatedAt: new Date().toISOString(), expiresAt: null };
const status = { workspaceId, instanceId, dsh: "ready", runningSha256: oldHash,
  selectedSha256: oldHash, recommendedSha256: nextHash, compatible: true, operation: null, recoveryAllowed: false };
const posts = [];
async function checkConfirmation(source = "云端") {
  await wait("更新并重启 DSH？");
  await wait(source + "工作台运行包");
  await wait("连接会短暂断开");
  await browser("wait", "--fn", `(() => {
    const bounds = document.querySelector('.ant-modal')?.getBoundingClientRect();
    return bounds?.width > 260 && bounds.left >= 0 && bounds.right <= innerWidth && Math.abs(bounds.top + bounds.bottom - innerHeight) < 5;
  })()`);
}
let localEnabled = true, relayAvailable = true, finishAfter = 0, localOnly = false, localReads = 0, interrupted = false;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/me") return success(account);
  if (pathname === "/api/console-extensions/catalog") return success([]);
  if (pathname === "/api/account-sessions") return success([{ ...account, id: account.userId }]);
  if (pathname === "/api/organizations") return success([{ id: organizationId, name: "更新测试", active: true, role: "member", permissions: { "workspace.read": "self", "workspace.start": "self", "workspace.open": "self", "workbench.manage": "self" } }]);
  if (pathname === base + "/sandboxes/mine") return success(localOnly ? null : workspace);
  if (localOnly && pathname === base + "/workbenches") return success([device]);
  if (pathname === base + "/workbenches") return localEnabled
    ? success([{ id: workspaceId, name: "云端工作台", source: "cloud", cloud: workspace, allowedActions: ["open"] }])
    : failure(404, "NOT_FOUND", "Local workbenches disabled");
  if (pathname === (localOnly ? localPath : updatePath)) {
    assert.equal(request.headers.get("X-Mothership-Account"), account.userId);
    if (!relayAvailable) return failure(503, "RELAY_UNREACHABLE", "Relay unavailable");
    if (request.method === "POST") {
      const body = await request.json();
      assert.match(body.requestId, /^[\da-f-]{36}$/i);
      assert.equal(body.expectedInstanceId, instanceId);
      assert.equal(body.expectedRunningSha256, status.runningSha256);
      assert.equal(body.expectedRecommendedSha256, nextHash);
      posts.push(body);
      status.operation = { requestId: body.requestId, targetSha256: nextHash, phase: "restarting", errorCode: null };
      status.dsh = "starting";
      interrupted = localOnly;
      finishAfter = Date.now() + 1600;
      if (posts.length === 1) {
        // Polling observes this accepted update before the POST response fails.
        await Bun.sleep(1350);
        return failure(503, "RELAY_UNREACHABLE", "Lost receipt");
      }
      return success({ requestId: body.requestId, targetSha256: nextHash }, { status: 202 });
    }
    if (localOnly) localReads++;
    if (interrupted) {
      interrupted = false;
      return failure(503, "RELAY_UNREACHABLE", "Device temporarily unavailable");
    }
    if (finishAfter > 0 && Date.now() >= finishAfter) {
      finishAfter = 0;
      status.dsh = "ready";
      status.selectedSha256 = status.runningSha256 = nextHash;
      status.operation.phase = "ready";
      status.recoveryAllowed = false;
    }
    return success(status);
  }
  if (pathname.startsWith("/api/")) return success(null);
  const asset = Bun.file(resolve("app/web/dist", pathname === "/workbench" ? "index.html" : pathname.slice(1)));
  return await asset.exists() ? new Response(asset) : new Response(null, { status: 404 });
} });

try {
  await browser("open", server.url.origin + "/workbench");
  await browser("set", "viewport", "1440", "900");
  await browser("set", "media", "dark", "reduced-motion");
  await wait("f123f1 → f1a3e1");
  await check(`(() => {
    const [open, update] = document.querySelectorAll('.workbench-card-actions button');
    return open.textContent === '打开 DSH 工作台' && update.textContent === '更新并重启' &&
      open.classList.contains('ant-btn-primary') && !update.classList.contains('ant-btn-primary') &&
      open.getBoundingClientRect().right < update.getBoundingClientRect().left;
  })()`);
  if (process.env.MOTHERSHIP_DSH_UPDATE_SCREENSHOT) await browser("screenshot", ".workbench-grid", process.env.MOTHERSHIP_DSH_UPDATE_SCREENSHOT);
  await click("更新并重启");
  await checkConfirmation();
  await click("取消");
  await browser("wait", "--fn", '!document.querySelector(".ant-modal-mask")');
  assert.equal(posts.length, 0);
  await browser("set", "viewport", "390", "844");
  await check("document.documentElement.scrollWidth === innerWidth");
  await click("更新并重启");
  await checkConfirmation();
  await browser("wait", "--fn", '!document.getAnimations().some(a => a.playState === "running" && a.effect.getTiming().iterations !== Infinity)');
  await browser("click", ".ant-modal-footer button:last-child");
  await wait("正在重启 DSH");
  await browser("wait", "--fn", "!document.body.innerText.includes('有新版本') && [...document.querySelectorAll('button')].some(b => b.textContent === '打开 DSH 工作台' && !b.disabled)");
  assert.equal(posts.length, 1);
  await check("!document.body.innerText.includes('暂时无法确认操作结果')");

  status.runningSha256 = status.selectedSha256 = oldHash;
  status.operation = { requestId: crypto.randomUUID(), targetSha256: nextHash, phase: "failed", errorCode: "DOWNLOAD_FAILED" };
  await browser("reload");
  await wait("当前工作台仍可使用");
  status.operation.phase = "rollingBack";
  status.operation.errorCode = "START_FAILED";
  status.dsh = "starting";
  await browser("reload");
  await wait("正在回退");
  await check("![...document.querySelectorAll('button')].some(b => b.textContent === '更新并重启' || b.textContent === '打开 DSH 工作台' && !b.disabled)");
  status.dsh = "ready";
  status.operation.phase = "rolledBack";
  await browser("reload");
  await wait("已回退");
  status.compatible = false;
  await browser("reload");
  await wait("底座与运行包不兼容");
  await check("!document.body.innerText.includes('更新并重启')");
  status.compatible = true;
  localEnabled = false;
  status.dsh = "failed";
  status.runningSha256 = null;
  status.recoveryAllowed = true;
  status.operation = null;
  for (const [code, message] of [["DOWNLOAD_FAILED", "运行包下载失败"], ["INTEGRITY_FAILED", "运行包校验失败"], ["START_FAILED", "DSH 启动失败"]]) {
    status.lastError = code;
    await browser("reload");
    await wait(message);
  }
  status.operation = { requestId: crypto.randomUUID(), targetSha256: nextHash, phase: "ready", errorCode: null };
  status.lastError = "ROLLBACK_FAILED";
  await browser("reload");
  await wait("运行包回退失败");
  await click("重新检查并启动");
  await wait("正在重启 DSH");
  await browser("wait", "--fn", "[...document.querySelectorAll('button')].some(b => b.textContent === '打开 DSH 工作台' && !b.disabled)");
  assert.equal(posts.length, 2);
  relayAvailable = false;
  await browser("reload");
  await wait("暂时无法检查 DSH 状态，请检查工作台连接。");
  assert.equal(posts.length, 2);
  console.log("PASS desktop/mobile update confirmation, same-container recovery and confirmation-only POST");

  localOnly = true;
  relayAvailable = true;
  Object.assign(status, { workspaceId: device.id, dsh: "ready", runningSha256: oldHash, selectedSha256: oldHash,
    operation: null, lastError: null, compatible: false, recoveryAllowed: false });
  await browser("reload");
  await wait("测试电脑");
  assert.equal(localReads, 0);
  device.allowedActions.push("update");
  await browser("reload");
  await wait("原电脑");
  await check("!document.body.innerText.includes('更新并重启')");
  status.compatible = true;
  await browser("set", "viewport", "320", "640");
  await browser("reload");
  await wait("f123f1 → f1a3e1");
  await check("document.documentElement.scrollWidth === innerWidth");
  await click("更新并重启");
  await checkConfirmation("本地");
  await check("document.querySelector('.ant-modal').innerText.includes('测试电脑')");
  await click("取消");
  await browser("wait", "--fn", '!document.querySelector(".ant-modal-mask")');
  assert.equal(posts.length, 2);
  await browser("set", "viewport", "1440", "900");
  await click("更新并重启");
  await checkConfirmation("本地");
  await browser("wait", "--fn", '!document.getAnimations().some(a => a.playState === "running" && a.effect.getTiming().iterations !== Infinity)');
  await browser("click", ".ant-modal-footer button:last-child");
  await wait("正在确认操作结果");
  await check("![...document.querySelectorAll('button')].some(b => b.textContent === '打开 DSH 工作台' && !b.disabled)");
  await wait("正在重启 DSH");
  await browser("wait", "--fn", "!document.body.innerText.includes('正在重启') && !document.body.innerText.includes('有新版本')");
  assert.equal(posts.length, 3);
  device.allowedActions = ["update", "restart"];
  device.dshState = status.dsh = "failed";
  status.operation = null;
  status.runningSha256 = null;
  status.recoveryAllowed = true;
  status.lastError = "START_FAILED";
  await browser("reload");
  await wait("重新检查并启动");
  await check("![...document.querySelectorAll('button')].some(b => b.textContent === '重启 DSH' && !b.disabled)");
  await click("重新检查并启动");
  await wait("正在重启 DSH");
  await check("![...document.querySelectorAll('button')].some(b => b.textContent === '重启 DSH' && !b.disabled)");
  assert.equal(posts.length, 4);
  console.log("PASS local devices require permission, compatible runtime and mutually exclusive recovery");
} catch (error) {
  console.error((await browser("snapshot").catch(() => ({ stdout: "" }))).stdout);
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.stop(true);
}
