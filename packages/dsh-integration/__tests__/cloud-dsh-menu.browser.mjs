import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { workbenchReply } from "./workbench-reply.mjs";
import { styles } from "../image/workbench/styles.mjs";
import { nativeAppearance } from "../image/appearance/palette.mjs";

const run = promisify(execFile);
const session = "cloud-dsh-menu-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, ...args], { timeout: 10000 });
const binding = "fixture-binding";
const headers = { "X-Mothership-Resource-Binding": binding };
const oldHash = "f123f1" + "0".repeat(58), nextHash = "f1a3e1" + "0".repeat(58);
const status = { workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(), dsh: "ready",
  runningSha256: oldHash, selectedSha256: oldHash, recommendedSha256: nextHash, compatible: true, operation: null };
const requests = [];
const trace = crypto.randomUUID();
let rejected = false, checks = 0;
let restarts = 0, rollingBack = false, unavailable = false, interrupted = false;
const entry = await build({
  stdin: { resolveDir: resolve("app"), contents: `
    import { createElement as h, useSyncExternalStore } from "react";
    import { installLocale, displayLocale, subscribeLocale } from "../packages/dsh-integration/image/locale.mjs";
    let language = "zh", packs;
    const listeners = new Set();
    installLocale({ effect: start => start(), locale: {
      register: (_, dictionaries) => { packs = dictionaries; return () => {}; },
      bind: () => (key, params) => packs[language][key].replace(/{([a-zA-Z0-9]+)}/g, (_, field) => params[field]),
      getSnapshot: () => ({ active: language }),
      subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    } }, "mothership.appearance");
    window.chooseLanguage = next => { language = next; for (const listener of listeners) listener(); };
    import { createRoot } from "react-dom/client";
    import { AccountMenu } from "../packages/dsh-integration/image/workbench/account-menu.mjs";
    const store = value => ({ getSnapshot: () => value, getFailure: () => undefined, subscribe: () => () => {} });
    const account = store({ name: "测试成员", organizationName: "测试组织", binding: "${binding}", workbench: { source: location.hash === "#local" ? "local" : "cloud" } });
    const connection = store("connected");
    function Footer() {
      useSyncExternalStore(subscribeLocale, displayLocale);
      return h(AccountMenu, { wide:true, account, connection });
    }
    createRoot(document.querySelector(".ms-dsh-footer")).render(h(Footer));
  ` },
  bundle: true, write: false, define: { "process.env.NODE_ENV": '"production"' },
  nodePaths: [resolve("app/node_modules")],
});
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/menu.js") return new Response(entry.outputFiles[0].contents, { headers: { "Content-Type": "text/javascript" } });
  if (pathname === "/api/v1/workbench/dsh-update") {
    assert.equal(request.headers.get("X-Mothership-Resource-Binding"), binding);
    if (rejected) {
      assert.equal(request.method, "GET");
      checks++;
      return Response.json({ requestId: trace, error: { code: "RELAY_UNREACHABLE", message: "DO_NOT_ECHO" } },
        { status: 503, headers: { ...headers, "X-Request-Id": trace } });
    }
    if (unavailable) return workbenchReply(null, { headers });
    if (request.method === "POST") {
      const body = await request.json();
      requests.push(body);
      assert.equal(body.expectedInstanceId, status.instanceId);
      assert.equal(body.expectedRunningSha256, oldHash);
      assert.equal(body.expectedRecommendedSha256, nextHash);
      if (requests.length === 1)
        return workbenchReply({ requestId: crypto.randomUUID(), targetSha256: nextHash }, { status: 202, headers });
      if (requests.length === 5) {
        status.operation = { requestId: body.requestId, targetSha256: nextHash, phase: "ready", errorCode: null };
        status.runningSha256 = nextHash;
        interrupted = true;
        return new Response(null, { status: 503 });
      }
      rollingBack = requests.length === 2;
      status.operation = { requestId: body.requestId, targetSha256: nextHash, phase: rollingBack ? "rollingBack" : "failed",
        errorCode: rollingBack ? "START_FAILED" : "ROLLBACK_FAILED" };
      status.dsh = rollingBack ? "starting" : "failed";
      if (requests.length === 4) {
        status.operation.phase = "ready";
        status.operation.errorCode = null;
        status.lastError = "START_FAILED";
      }
      return workbenchReply({ requestId: body.requestId, targetSha256: nextHash }, { status: 202, headers });
    }
    if (interrupted) {
      interrupted = false;
      return new Response(null, { status: 503 });
    }
    if (rollingBack) {
      rollingBack = false;
      const response = workbenchReply(status, { headers });
      status.operation.phase = "rolledBack";
      status.dsh = "ready";
      return response;
    }
    return workbenchReply(status, { headers });
  }
  if (pathname === "/api/v1/workbench/restart" && request.method === "POST") {
    assert.equal(request.headers.get("X-Mothership-Resource-Binding"), binding);
    restarts++;
    if (restarts === 1) return new Response(null, { status: 204 });
    if (restarts === 2) return Response.json({ requestId: trace, error: { code: "RESULT_UNKNOWN", message: "DO_NOT_ECHO" } },
      { status: 503, headers: { ...headers, "X-Request-Id": trace } });
    return workbenchReply(null, { headers });
  }
  if (pathname === "/") return new Response(`<meta charset="utf-8"><title>原生工作台测试</title><style>${nativeAppearance({}).css}${styles}
    .ms-dsh-footer { width: 240px; background: var(--ms-forest); position: fixed; bottom: 0; }
    </style><div class="ms-dsh-footer"></div><script src="/menu.js"></script>`, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
  return new Response(null, { status: 404 });
} });
const menu = async () => {
  await browser("click", ".ms-dsh-account-trigger");
  await browser("find", "role", "button", "click", "--name", "重启 DSH", "--exact");
  await browser("wait", "--fn", "document.querySelector('dialog') && !document.querySelector('dialog').innerText.includes('正在检查 DSH 状态')");
};
try {
  await browser("open", server.url.href);
  await browser("set", "viewport", "390", "844");
  await menu();
  await browser("wait", "--text", "f123f1 → f1a3e1");
  await browser("wait", "--text", "云端工作台运行包");
  await browser("wait", "--text", "连接会短暂断开");
  await browser("wait", "--fn", "document.querySelector('dialog').getBoundingClientRect().right <= innerWidth");
  await browser("find", "role", "button", "click", "--name", "取消", "--exact");
  assert.equal(requests.length, 0);
  await menu();
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--text", "无法确认重启结果");
  assert.equal(requests.length, 1);
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--text", "正在回退");
  await browser("wait", "--text", "已回退");
  await browser("reload");
  await menu();
  await browser("wait", "--text", "已回退");
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--text", "运行包回退失败");
  await browser("wait", "--text", "请返回 Mothership 的「我的工作台」");
  assert.equal(requests.length, 3);
  status.lastError = "INTEGRITY_FAILED";
  await browser("reload");
  await menu();
  await browser("wait", "--text", "运行包校验失败");
  status.lastError = null;
  status.operation = null;
  status.dsh = "ready";
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--text", "DSH 启动失败");
  status.compatible = false;
  await browser("reload");
  await menu();
  await browser("wait", "--text", "底座与运行包不兼容");
  status.compatible = true;
  status.dsh = "ready";
  status.operation = null;
  status.runningSha256 = nextHash;
  status.lastError = null;
  await browser("set", "viewport", "1440", "900");
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "确认重启", "--exact");
  await browser("wait", "--text", "无法确认重启结果");
  assert.equal(restarts, 1);
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "确认重启", "--exact");
  await browser("wait", "--text", "避免重复重启");
  await browser("click", "dialog summary");
  await browser("wait", "--text", "RESULT_UNKNOWN");
  await browser("set", "viewport", "390", "844");
  await browser("eval", "window.chooseLanguage('en')");
  await browser("wait", "--text", "Restart could not be confirmed");
  await browser("wait", "--text", trace);
  await browser("wait", "--fn", "document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth");
  assert(!(await browser("snapshot")).stdout.includes("DO_NOT_ECHO"));
  assert.equal(restarts, 2);
  await browser("open", server.url.href + "#local");
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "确认重启", "--exact");
  await browser("wait", "--fn", "!document.querySelector('dialog')");
  assert.equal(restarts, 3);
  assert.equal(requests.length, 4);
  unavailable = true;
  await menu();
  await browser("wait", "--text", "原电脑");
  await browser("wait", "--text", "确认重启");
  await browser("find", "role", "button", "click", "--name", "取消", "--exact");
  unavailable = false;
  status.runningSha256 = oldHash;
  status.compatible = false;
  await menu();
  await browser("wait", "--text", "原电脑");
  await browser("wait", "--text", "确认重启");
  assert(!(await browser("snapshot")).stdout.includes('button "更新并重启"'));
  await browser("find", "role", "button", "click", "--name", "取消", "--exact");
  status.lastError = "RELEASE_CHANGED";
  await menu();
  await browser("wait", "--text", "发布序号重复");
  await browser("wait", "--text", "确认重启");
  assert(!(await browser("snapshot")).stdout.includes('button "更新并重启"'));
  status.lastError = null;
  status.compatible = true;
  await browser("set", "viewport", "320", "640");
  await browser("reload");
  await menu();
  await browser("wait", "--text", "本地工作台运行包");
  await browser("wait", "--text", "f123f1 → f1a3e1");
  await browser("wait", "--fn", "document.querySelector('dialog').getBoundingClientRect().right <= innerWidth");
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--fn", "!document.querySelector('dialog')");
  assert.equal(requests.length, 5);
  assert.equal(restarts, 3);
  assert.equal(interrupted, false);
  rejected = true;
  await menu();
  await browser("click", "dialog summary");
  for (const [locale, text] of [["en", "workspace relay"], ["zh", "工作台中继"]]) {
    await browser("eval", "window.chooseLanguage('" + locale + "')");
    await browser("wait", "--text", text);
    await browser("wait", "--text", trace);
    await browser("wait", "--fn", "document.querySelector('dialog details').open && document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth");
    assert(!(await browser("snapshot")).stdout.includes("DO_NOT_ECHO"));
  }
  assert.equal(checks, 1);
  console.log("PASS cloud/local DSH updates, lost receipt, compatibility guidance and bound restart");
} catch (error) {
  console.error((await browser("snapshot").catch(() => ({ stdout: "" }))).stdout);
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.stop(true);
}
