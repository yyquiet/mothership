import { success, failure } from "./api-fixture.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { workbenchReconnectUrl } from "../../../../packages/dsh-integration/contracts.ts";

const run = promisify(execFile);
const session = "local-workbenches-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--ignore-https-errors", "--session", session, "--download-path", dir, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
async function click(name) {
  await browser("wait", "--fn", '!document.querySelector(".ant-drawer-content-wrapper[class*=motion], .ant-drawer-content-wrapper[class*=enter]")');
  await browser("eval", `[...document.querySelectorAll("button")].find(button =>
    button.textContent.trim() === ${JSON.stringify(name)} && button.getClientRects().length)?.scrollIntoView({ block: "center", behavior: "instant" })`);
  await browser("find", "role", "button", "click", "--name", name, "--exact");
}
const wait = phrase => browser("wait", "--text", phrase);
const drawerClosed = () => browser("wait", "--fn", "!document.querySelector('.ms-work-drawer')");
const modalAccept = async () => {
  const selector = ".ant-modal-footer button.ant-btn-primary";
  await browser("wait", "--fn", `(() => {
    const dialog = document.querySelector(".ant-modal");
    const bounds = dialog?.getBoundingClientRect();
    return bounds?.width > 260 && bounds.left >= 0 && bounds.right <= innerWidth &&
      Math.abs(bounds.top + bounds.bottom - innerHeight) < 5 && !dialog.getAnimations().length;
  })()`);
  await browser("wait", "--fn", `(() => {
    const action = document.querySelector(${JSON.stringify(selector)});
    const rect = action?.getBoundingClientRect();
    return rect?.width > 0 && !action.disabled &&
      action.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })()`);
  await browser("focus", selector);
  await browser("press", "Enter");
};
const accountId = crypto.randomUUID(), organizationId = crypto.randomUUID(), originId = crypto.randomUUID();
const account = { userId: accountId, email: "local-browser@example.test", name: "测试成员", platformAdmin: false, platformRoles: [], permissions: {} };
const item = (name, targetOS, state) => ({
  id: crypto.randomUUID(), source: "local", name, targetOS, lastSeenAt: new Date().toISOString(),
  bindingGeneration: 1, pairing: null, connectionState: state === "unknown" ? "offline" : "online", dshState: state,
  allowedActions: ["rebind", "remove", state === "ready" ? "open" : state === "failed" ? "restart" : "resume"],
});
const offline = item("外出 Linux", "linux", "unknown");
offline.canDownloadManager = true;
const ready = item("办公室 Mac", "macos", "ready");
ready.allowedActions.push("openLocal");
ready.canToggleAutostart = true;
ready.launcherUpdateAvailable = true;
const failing = item("待修复 Windows", "windows", "failed");
const items = [ready, offline, failing];
const cloud = { id: crypto.randomUUID(), memberId: accountId, state: "ready", operation: null, error: null,
  retained: false, persistent: true, poolId: "fixture", expiresAt: new Date(Date.now() + 600_000).toISOString() };
const issuedCode = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const calls = [];
const templates = [];
let redirectTemplate = false;
const downloadLabel = "下载工作台管理脚本";
async function download(item, extension, pairing, auto = false, language = "zh-CN") {
  const path = join(dir, item.name + extension);
  if (!auto) {
    await browser("wait", "--fn", "!document.querySelector('.ms-work-drawer .anticon-loading, .ms-work-drawer .ant-btn-loading')");
    await click(language === "en-US" ? "Download management script" : downloadLabel);
  }
  let text;
  for (let n = 0; n < 100 && !text; n++) {
    await Bun.sleep(50);
    text = await readFile(path, "utf8").catch(() => undefined);
  }
  assert(text, "Missing download " + extension);
  assert.equal(text.split("\n")[0], "language=" + language);
  const encoded = text.match(/\npayload=([A-Za-z0-9_-]+)\r?\n$/)?.[1];
  assert(encoded, "Unexpected template length " + text.length);
  const data = JSON.parse(Buffer.from(encoded, "base64url"));
  const os = pairing?.targetOS ?? item.targetOS;
  assert.deepEqual(data, { platform: server.url.origin, workbench: item.id, name: item.name, os,
    ...(pairing && { pairing: pairing.id, expectedGeneration: pairing.expectedGeneration, code: issuedCode, expiresAt: pairing.expiresAt }) });
  assert.equal(templates.at(-1), "/downloads/local-workbench/v1/manage." + (os === "windows" ? "cmd" : "sh"));
  await rm(path);
}
async function checkManualCommands() {
  await wait(downloadLabel);
  assert.equal((await browser("eval", "document.querySelectorAll('.ms-work-drawer textarea').length")).stdout.trim(), "0");
  await click("手动执行命令");
  await browser("wait", "--fn", `(() => {
    const panel = document.querySelector(".ms-work-drawer textarea")?.closest(".ant-collapse-item");
    return !!panel && !panel.getAnimations({ subtree: true }).length;
  })()`);
}
let enrollment;
let operation;
let catalogStatus = 200;
const dir = await mkdtemp(join(tmpdir(), "local-workbench-browser-"));
let server, signedIn = true;
const handoffs = [], receipts = [];
const operationId = crypto.randomUUID();
const localHost = `l-${originId}.${crypto.randomUUID().replaceAll("-", "")}.localhost`;
let confirmation = "pending";
const loopback = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname !== "/_handoff") return new Response(null, { status: 404 });
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("origin"), server.url.origin);
  assert.equal(await request.text(), "ticket=" + "a".repeat(32));
  handoffs.push(url.hostname);
  return new Response("<h1>本机工作台夹具</h1>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
} });
try {
  const key = join(dir, "test-key.pem"), cert = join(dir, "test-cert.pem");
  const http = process.env.MOTHERSHIP_BROWSER_TEST_HTTP === "true";
  if (!http) await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1",
    "-nodes", "-subj", "/CN=127.0.0.1"]);
  const base = "/api/organizations/" + organizationId + "/workbenches";
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, ...(http ? {} : { tls: { key: Bun.file(key), cert: Bun.file(cert) } }), async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/downloads/")) {
      assert.equal(request.headers.get("X-Mothership-Account"), accountId);
      templates.push(request.url.slice(server.url.origin.length));
      if (redirectTemplate) return Response.redirect(new URL("/unexpected", server.url));
      return new Response("language=@WORKBENCH_LANGUAGE@\npayload=@WORKBENCH_PAYLOAD@" + (path.endsWith(".cmd") ? "\r\n" : "\n"));
    }
    if (path === "/api/console-extensions/catalog") return success([]);
    if (path === "/api/me") return signedIn ? success(account) : failure(401, "UNAUTHENTICATED", "请登录");
    if (path === "/api/auth/sign-in/email") { signedIn = true; return Response.json({ ok: true }); }
    if (path === "/api/account-sessions") return success(signedIn ? [{ ...account, id: accountId }] : []);
    if (path === "/api/organizations") return success([{ id: organizationId, name: "测试组织", active: true, role: "member", permissions: { "workspace.read": "self", "workspace.start": "self", "workspace.open": "self", "workbench.manage": "self", "model.use": "organization" } }]);
    if (path.endsWith("/sandboxes/mine")) return success(account.platformAdmin ? null : cloud);
    if (path.endsWith("/sandboxes/" + cloud.id + "/dsh-update")) {
      const hash = "1".repeat(64);
      return success({ workspaceId: cloud.id, instanceId: "running", dsh: "ready", runningSha256: hash,
        selectedSha256: hash, recommendedSha256: hash, compatible: true, operation: null, recoveryAllowed: false });
    }
    if (path.startsWith(base)) {
      assert.equal(request.headers.get("X-Mothership-Account"), accountId);
      if (path === base) {
        if (catalogStatus === 403) return failure(403, "ACCESS_REVOKED", "无权访问此组织的工作台");
        if (catalogStatus === 503) return failure(503, "UNAVAILABLE", "工作台服务暂不可用");
        return success([{ id: cloud.id, name: "云端工作台", source: "cloud", cloud, allowedActions: ["open"] }, ...items]);
      }
      const written = request.headers.get("Idempotency-Key");
      if (enrollment && path === base + "/" + enrollment.id && request.method === "DELETE") {
        items.splice(items.findIndex(entry => entry.id === enrollment.id), 1);
        return success(null);
      }
      if (path === base + "/local" || path === base + "/" + offline.id + "/pairings" || path === base + "/" + enrollment?.id + "/pairings") {
        assert.match(written, /^[\da-f-]{36}$/i);
        const body = await request.json();
        const rebind = path === base + "/" + offline.id + "/pairings";
        if (rebind) {
          assert.deepEqual(body, { purpose: "rebind", expectedGeneration: 1, targetOS: "windows", confirmRebind: true });
          enrollment = offline;
        } else if (path.endsWith("/pairings")) {
          assert.deepEqual(body, { purpose: "initial", expectedGeneration: 0, targetOS: "windows" });
        } else {
          assert.deepEqual(body, { name: "新本地工作台", targetOS: "windows" });
          enrollment = { ...item(body.name, body.targetOS, "unknown"), connectionState: "pending", lastSeenAt: null,
            bindingGeneration: 0, canDownloadManager: true, allowedActions: ["pair", "remove"] };
          items.push(enrollment);
        }
        const pairing = { id: crypto.randomUUID(), purpose: rebind ? "rebind" : "initial", targetOS: body.targetOS,
          expectedGeneration: enrollment.bindingGeneration, expiresAt: new Date(Date.now() + 900_000).toISOString(), status: "issued" };
        enrollment.pairing = pairing;
        return success({ workbench: enrollment, pairing, code: issuedCode }, { status: 201 });
      }
      if (path === base + "/" + ready.id + "/connect") {
        const body = await request.json().catch(() => null);
        if (body?.expectedOriginId && body.expectedOriginId !== originId) return failure(409, "GENERATION_CHANGED", "generation changed");
        calls.push(body);
        if (body?.mode === "local") return success({ url: "http://" + localHost + ":" + loopback.port + "/_handoff", ticket: "a".repeat(32), operationId });
        return success({ url: new URL("/_handoff", server.url).href, ticket: "a".repeat(32) });
      }
      if (path === base + "/" + ready.id + "/local-handoffs/" + operationId) {
        receipts.push(request.method);
        return success({ status: request.method === "DELETE" && confirmation === "pending" ? "cancelled" : confirmation });
      }
      if (path === base + "/" + failing.id + "/restart") {
        assert.match(written, /^[\da-f-]{36}$/i);
        assert.deepEqual(await request.json(), { expectedGeneration: failing.bindingGeneration });
        operation = { id: crypto.randomUUID(), workbenchId: failing.id, kind: "restart", status: "queued", bindingGeneration: failing.bindingGeneration,
          createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), dispatchedAt: null, finishedAt: null, errorCode: null };
        return success(operation, { status: 202 });
      }
      if (path === base + "/" + failing.id + "/operations/" + operation?.id)
        return success({ ...operation, status: "failed", finishedAt: new Date().toISOString(), errorCode: "DSH_STATE" });
    }
    if (path === "/_handoff") return new Response("<meta charset=utf-8><h1>原生工作台夹具</h1>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (path.startsWith("/api/")) return success(null);
    const file = Bun.file(resolve("app/web/dist", path === "/workbench" ? "index.html" : path.slice(1)));
    return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
  } });

  await browser("open", server.url.origin + "/workbench");
  await browser("set", "viewport", "1440", "900");
  await browser("set", "media", "light", "reduced-motion");
  await wait("办公室 Mac");
  await wait("外出 Linux");
  await wait("待修复 Windows");
  await browser("wait", "--fn", `document.querySelector('.workbench-card[data-source="cloud"] .workbench-card-status')?.textContent === "可打开"`);
  await browser("wait", "--fn", `(() => {
    const cloud = document.querySelector('.workbench-card[aria-label="云端工作台"]');
    const local = document.querySelector('.workbench-card[aria-label="办公室 Mac"]');
    if (!cloud || !local || document.querySelector(".workbench-grid").innerText.includes("最近导出")) return false;
    const first = document.querySelector('.workbench-header-actions button.ant-btn-primary');
    const second = local.querySelector('.workbench-card-actions button');
    return cloud.querySelector('h2').textContent === '云端工作台' && local.querySelector('h2').textContent === '办公室 Mac' &&
      !cloud.querySelector('.workbench-card-source-label') &&
      local.querySelector('.workbench-card-source-label').textContent.trim() === '本地电脑' &&
      [cloud, local].every(card => card.querySelector('.workbench-card-status').textContent === '可打开') &&
      first.classList.contains('ant-btn-primary') && second.classList.contains('ant-btn-primary') &&
      [first, second].every(button => {
        const style = getComputedStyle(button);
        return style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.color !== style.backgroundColor;
      }) &&
      first.textContent.trim() === '打开 DSH 工作台' && !first.disabled && !second.disabled &&
      first.getBoundingClientRect().bottom <= cloud.getBoundingClientRect().top &&
      Math.abs(cloud.getBoundingClientRect().bottom - local.getBoundingClientRect().bottom) < 1;
  })()`);
  async function checkLauncherAlignment() {
    const offset = await browser("eval", `(() => {
      const card = document.querySelector('.workbench-card[aria-label="办公室 Mac"]');
      const button = card.querySelector('.workbench-card-feedback button.ant-btn-link');
      const text = document.createRange();
      text.selectNodeContents(button.querySelector('span'));
      if (text.getBoundingClientRect().right > card.getBoundingClientRect().right) return "overflow";
      return text.getBoundingClientRect().left - card.querySelector('.workbench-card-detail').getBoundingClientRect().left;
    })()`);
    assert.ok(Math.abs(Number(offset.stdout.trim())) < 1, "Launcher notice offset in px: " + offset.stdout.trim());
  }
  await checkLauncherAlignment();
  if (process.env.MOTHERSHIP_WORKBENCH_GRID_SCREENSHOT) {
    await browser("set", "media", "dark", "reduced-motion");
    await browser("eval", `(() => {
      const grid = document.querySelector('.workbench-grid');
      grid.style.maxWidth = '534px';
      for (const card of [...grid.children].slice(2)) card.style.display = 'none';
    })()`);
    await browser("screenshot", ".workbench-grid", process.env.MOTHERSHIP_WORKBENCH_GRID_SCREENSHOT);
    await browser("eval", `(() => {
      const grid = document.querySelector('.workbench-grid');
      grid.style.removeProperty('max-width');
      for (const card of [...grid.children].slice(2)) card.style.removeProperty('display');
    })()`);
    await browser("set", "media", "light", "reduced-motion");
  }
  const visible = (await browser("snapshot")).stdout;
  for (const name of ["办公室 Mac", "外出 Linux", "待修复 Windows"]) assert(visible.includes(`button "管理「${name}」"`));
  assert(!/button "(?:换机)?重新绑定|button "移除登记/.test(visible));
  assert.equal((await browser("eval", "getComputedStyle(document.querySelector('.workbench-grid')).gridTemplateColumns.split(' ').length > 1")).stdout.trim(), "true");
  assert.equal(visible.match(/button "在本机打开"/g)?.length, 1);
  const openButton = '[aria-label="办公室 Mac"] button.workbench-open';
  const waitForHint = text => browser("wait", "--fn", `[...document.querySelectorAll('[role="tooltip"]')].some(hint => {
    const bounds = hint.getBoundingClientRect();
    return hint.textContent.includes(${JSON.stringify(text)}) && bounds.width > 0 &&
      bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
  })`);
  await browser("hover", openButton + ".ant-btn-primary");
  await waitForHint("文件和终端数据由平台中转");
  await browser("hover", openButton + ":not(.ant-btn-primary)");
  await waitForHint("仅限运行此工作台的电脑");
  assert.deepEqual(handoffs, []);
  assert.deepEqual(calls, []);
  await browser("eval", "window.savedOpen = window.open; window.open = () => null");
  await click("在本机打开");
  await wait("浏览器已拦截新标签页");
  assert.deepEqual(calls, []);
  await browser("eval", "window.open = window.savedOpen");
  const direct = { mode: "local", expectedGeneration: 1 };
  await click("在本机打开");
  await browser("tab", "t2");
  await wait("本机工作台夹具");
  assert.equal((await browser("eval", "window.opener === null")).stdout.trim(), "true");
  await browser("tab", "t1");
  const warning = "该工作台可能不在当前电脑上，请使用「打开」进行远程访问。";
  await wait(warning);
  assert.equal((await browser("eval", `document.querySelectorAll('[aria-label="办公室 Mac"] .ant-alert button').length`)).stdout.trim(), "0");
  assert.deepEqual(handoffs, [localHost]);
  assert.deepEqual(calls, [direct]);
  assert(receipts.includes("GET") && receipts.at(-1) === "DELETE");
  for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1280, 720], [1440, 900]]) {
    await browser("set", "viewport", String(width), String(height));
    if (width === 320) {
      await browser("focus", openButton + ".ant-btn-primary");
      await waitForHint("文件和终端数据由平台中转");
    }
    await browser("wait", "--fn", "document.documentElement.scrollWidth <= document.documentElement.clientWidth");
  }
  await browser("click", openButton + ".ant-btn-primary");
  await browser("tab", "t3");
  await wait("原生工作台夹具");
  assert.deepEqual(calls, [direct, null]);
  await browser("tab", "t1");
  await browser("wait", "--fn", "!document.querySelector('.workbench-open .anticon-loading')");
  assert(!(await browser("snapshot")).stdout.includes(warning));
  confirmation = "confirmed";
  async function switchLanguage(code) {
    await browser("tab", "new", server.url.origin + "/api/organizations");
    await browser("eval", `localStorage.setItem("mothership:language", ${JSON.stringify(code)})`);
    await browser("tab", "close");
    await browser("tab", "t1");
    await browser("wait", "--fn", `document.documentElement.lang === ${JSON.stringify(code)}`);
  }
  await switchLanguage("en-US");
  await wait("Open locally");
  await browser("set", "viewport", "320", "640");
  await browser("focus", openButton + ":not(.ant-btn-primary)");
  await waitForHint("Only on the computer running this workspace");
  assert.equal((await browser("eval", "document.documentElement.scrollWidth <= innerWidth")).stdout.trim(), "true");
  await browser("set", "viewport", "1440", "900");
  await click("Open locally");
  await browser("tab", "t5");
  await wait("本机工作台夹具");
  assert.equal((await browser("eval", 'new URL(location.href).searchParams.get("lang") === "en"')).stdout.trim(), "true");
  await browser("tab", "t1");
  await switchLanguage("zh-CN");
  await browser("wait", "--fn", "!document.querySelector('.workbench-card .ant-btn-loading')");
  assert.equal(receipts.at(-1), "GET");
  assert.deepEqual(calls.splice(0), [direct, null, direct]);
  assert(!(await browser("snapshot")).stdout.includes(warning));
  console.log("PASS desktop and mobile direct launch, blocked popup, timeout cancellation, explicit relay and confirmation");
  if (http) await browser("eval", "Object.defineProperty(crypto, 'randomUUID', { value: undefined })");
  await click("原机恢复");
  await wait("选择「启动」");
  await download(offline, ".sh");
  await checkManualCommands();
  const readCommand = async () => (await browser("get", "value", 'textarea[aria-label="终端命令"]')).stdout.trim();
  assert.match(await readCommand(), /sh -s -- resume/);
  assert((await readCommand()).includes(server.url.origin + "/downloads/local-workbench/"));
  assert(!(await readCommand()).includes("--code"));
  await click("返回工作台");
  await drawerClosed();

  await click("连接本地 DSH");
  await browser("fill", "#local-workbench-name", "新本地工作台");
  await browser("wait", ".ant-drawer-content-wrapper:not([class*=enter]):not([class*=motion]) #local-workbench-os");
  await browser("click", '#local-workbench-os label:has(input[value="windows"])');
  await click("继续");
  await wait(downloadLabel);
  await wait("绑定前请勿转发");
  await switchLanguage("en-US");
  await browser("set", "viewport", "320", "640");
  await wait("Keep the file private");
  await download(enrollment, ".cmd", enrollment.pairing, false, "en-US");
  assert.equal((await browser("eval", "document.querySelector('.ms-work-drawer .ant-drawer-body').scrollWidth <= document.querySelector('.ms-work-drawer .ant-drawer-body').clientWidth")).stdout.trim(), "true");
  await switchLanguage("zh-CN");
  await browser("set", "viewport", "1440", "900");
  const firstPairing = enrollment.pairing;
  await download(enrollment, ".cmd", firstPairing);
  await download(enrollment, ".cmd", firstPairing);
  await checkManualCommands();
  await wait("复制命令");
  const command = await readCommand();
  assert.match(command, /bootstrap\.ps1/);
  assert(command.includes(server.url.origin + "/downloads/local-workbench/"));
  assert(command.includes(issuedCode));
  // Loopback HTTP exposes the Clipboard API, unlike an intranet IP. Keep test data off the OS clipboard.
  await browser("eval", `(() => {
    const field = document.querySelector('textarea[aria-label="终端命令"]');
    const clipboard = ${http} ? undefined : { writeText: async text => { window.copiedCommand = text; } };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    document.execCommand = action => {
      if (clipboard || action !== "copy" || document.activeElement !== field) return false;
      window.copiedCommand = field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    };
  })()`);
  await click("复制命令");
  assert.equal((await browser("eval", `window.copiedCommand === document.querySelector('textarea[aria-label="终端命令"]').value`)).stdout.trim(), "true");
  await wait("已复制");
  async function checkCopyFeedback(english, chinese) {
    for (const [code, text] of [["en-US", english], ["zh-CN", chinese]]) {
      await switchLanguage(code);
      await browser("wait", "--fn", `document.querySelector('.ant-drawer [role=status]')?.textContent === ${JSON.stringify(text)}`);
    }
    assert.equal(await readCommand(), command);
  }
  await checkCopyFeedback("Copied", "已复制");
  await browser("eval", `(() => {
    if (navigator.clipboard) navigator.clipboard.writeText = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    document.execCommand = () => false;
  })()`);
  await click("复制命令");
  await wait("手动复制");
  assert.equal((await browser("eval", `(() => {
    const field = document.activeElement;
    return field.tagName === "TEXTAREA" && field.selectionStart === 0 && field.selectionEnd === field.value.length;
  })()`)).stdout.trim(), "true");
  await checkCopyFeedback("Copy the selected command manually.", "请手动复制已选中的命令。");
  await browser("eval", "delete window.copiedCommand; delete navigator.clipboard; delete document.execCommand");
  await click("返回工作台");
  await drawerClosed();
  await wait("新本地工作台");
  const afterIssuance = (await browser("snapshot")).stdout;
  assert(!afterIssuance.includes(issuedCode));
  assert(afterIssuance.includes('button "管理「新本地工作台」"'));
  console.log("PASS separate workbench rows, secret-free recovery, and Windows enrollment");

  await browser("reload");
  await wait("继续配对");
  await click("继续配对");
  await wait("旧文件中未使用的配对码将失效");
  await click("重新生成并下载");
  await wait(downloadLabel);
  assert.notEqual(firstPairing.id, enrollment.pairing.id);
  await download(enrollment, ".cmd", enrollment.pairing, true);
  await click("返回工作台");
  await drawerClosed();
  await browser("scrollintoview", 'button[aria-label="管理「新本地工作台」"]');
  await click("管理「新本地工作台」");
  await wait("管理本地工作台");
  const unbound = (await browser("snapshot")).stdout;
  assert(unbound.includes("工作台 ID") && unbound.includes(enrollment.id));
  assert(!unbound.includes("换机重新绑定") && !unbound.includes(downloadLabel));
  await click("移除工作台登记");
  await wait("本机项目文件和会话会保留");
  await modalAccept();
  await browser("wait", "--fn", "document.querySelector('[role=region][aria-label=\"新本地工作台\"]') === null");
  await drawerClosed();
  await click("管理「外出 Linux」");
  await wait("管理本地工作台");
  await click("换机重新绑定");
  await browser("wait", "--fn", "document.querySelectorAll('.ms-work-drawer').length === 1");
  await browser("wait", ".ant-drawer-content-wrapper:not([class*=motion]):not([class*=enter]) .ms-work-drawer-footer button:last-child");
  await browser("click", '#local-workbench-os label:has(input[value="windows"])');
  await browser("scrollintoview", ".ms-work-drawer-footer button:last-child");
  await browser("click", ".ms-work-drawer-footer button:last-child");
  await modalAccept();
  await wait(downloadLabel);
  await download(offline, ".cmd", offline.pairing);
  await checkManualCommands();
  await wait("复制命令");
  assert((await readCommand()).includes(offline.id));
  assert.equal(offline.pairing.expectedGeneration, 1);
  await click("返回工作台");
  await drawerClosed();
  console.log("PASS removing a registration and rebinding target only the selected card");

  await click("有新版启动器可用，查看更新步骤");
  await wait("管理本地工作台");
  await wait("在原电脑上先执行停止命令，再执行启动命令");
  assert(!(await browser("snapshot")).stdout.includes(downloadLabel));
  await browser("wait", 'textarea[aria-label="停止命令"]');
  await click("登录时启动");
  const login = (await browser("get", "value", 'textarea[aria-label="登录时启动命令"]')).stdout.trim();
  assert(login.includes("sh -s -- toggle-autostart") && login.includes(ready.id));
  await browser("wait", "--fn", `(() => {
    const panel = document.querySelector('textarea[aria-label="登录时启动命令"]')?.closest(".ant-collapse-item");
    return !!panel && !panel.getAnimations({ subtree: true }).length;
  })()`);
  await browser("eval", `Object.defineProperty(navigator, "clipboard", {
    configurable: true, value: { writeText: async text => { window.copiedCommand = text; } }
  }); true`);
  await click("复制命令");
  await wait("已复制");
  assert.equal((await browser("eval", 'window.copiedCommand === document.querySelector(\'textarea[aria-label="登录时启动命令"]\').value')).stdout.trim(), "true");
  await browser("eval", "delete window.copiedCommand; delete navigator.clipboard");
  await switchLanguage("en-US");
  await wait("Start at sign-in");
  await wait("On the original computer, run the stop command and then the start command");
  await browser("set", "viewport", "320", "640");
  await checkLauncherAlignment();
  assert.equal((await browser("get", "value", 'textarea[aria-label="Start at sign-in command"]')).stdout.trim(), login);
  assert.equal((await browser("eval", "document.querySelector('.ms-work-drawer .ant-drawer-body').scrollWidth <= document.querySelector('.ms-work-drawer .ant-drawer-body').clientWidth")).stdout.trim(), "true");
  await switchLanguage("zh-CN");
  await click("返回工作台");
  await drawerClosed();
  await browser("set", "viewport", "1440", "900");
  console.log("PASS launcher update opens existing commands, sign-in command survives language and viewport changes");
  await browser("set", "viewport", "390", "844");
  await browser("set", "media", "dark", "reduced-motion");
  await checkLauncherAlignment();
  assert.equal((await browser("eval", "getComputedStyle(document.querySelector('.workbench-grid')).gridTemplateColumns.split(' ').length")).stdout.trim(), "1");
  await click("管理「办公室 Mac」");
  await wait("管理本地工作台");
  assert.equal((await browser("eval", "document.documentElement.scrollWidth <= document.documentElement.clientWidth")).stdout.trim(), "true");
  await click("登录时启动");
  await wait("已关闭时会开启");
  assert.equal((await browser("get", "value", 'textarea[aria-label="登录时启动命令"]')).stdout.trim(), login);
  await click("登录时启动");
  await click("卸载本地 DSH");
  await wait("~/Library/Application Support/Mothership/LocalWorkbenches");
  assert.equal((await browser("eval", "document.querySelector('.ms-work-drawer .ant-drawer-body').scrollWidth <= document.querySelector('.ms-work-drawer .ant-drawer-body').clientWidth")).stdout.trim(), "true");
  await click("卸载本地 DSH");
  await click("停止和启动命令");
  const stop = (await browser("get", "value", 'textarea[aria-label="停止命令"]')).stdout.trim();
  const resume = (await browser("get", "value", 'textarea[aria-label="启动命令"]')).stdout.trim();
  assert(stop.includes("sh -s -- stop") && stop.includes(ready.id));
  assert(resume.includes("sh -s -- resume") && resume.includes(ready.id));
  await click("返回工作台");
  await drawerClosed();
  ready.canDownloadManager = true;
  await browser("reload");
  await wait("办公室 Mac");
  await click("有新版启动器可用，查看更新步骤");
  await wait("3. 重启并更新");
  await checkManualCommands();
  await browser("wait", 'textarea[aria-label="登录时启动命令"]');
  await switchLanguage("en-US");
  await wait("3. Restart and update");
  await wait("Run commands manually");
  await browser("set", "viewport", "320", "640");
  assert.equal((await browser("eval", "document.querySelector('.ms-work-drawer .ant-drawer-body').scrollWidth <= document.querySelector('.ms-work-drawer .ant-drawer-body').clientWidth")).stdout.trim(), "true");
  await switchLanguage("zh-CN");
  await click("返回工作台");
  await drawerClosed();
  await browser("set", "viewport", "1440", "900");
  await click("管理「办公室 Mac」");
  await wait(downloadLabel);
  redirectTemplate = true;
  await click(downloadLabel);
  await wait("无法下载管理脚本。请重试，或展开「手动执行命令」复制命令。");
  await switchLanguage("en-US");
  await wait("Could not download the management script");
  await switchLanguage("zh-CN");
  redirectTemplate = false;
  await download(ready, ".command");
  await click("返回工作台");
  await drawerClosed();
  assert.equal(templates.length, 8);
  await browser("set", "viewport", "390", "844");
  console.log("PASS management script downloads, reissue, cross-system pairing, manual fallback and bilingual upgrade guide");
  const mobile = (await browser("snapshot")).stdout;
  assert(!mobile.includes("换机重新绑定"));
  await browser("scrollintoview", '[aria-label="待修复 Windows"]');
  await click("重启 DSH");
  await wait("重启会中断这台设备");
  await modalAccept();
  await wait("本次未再次重启");
  const failedRestart = operation.id;
  await switchLanguage("en-US");
  await wait("DSH changed state");
  assert.equal((await browser("eval", "document.documentElement.scrollWidth <= innerWidth")).stdout.trim(), "true");
  await switchLanguage("zh-CN");
  await wait("本次未再次重启");
  assert.equal(operation.id, failedRestart);
  const viewport = (await browser("eval", "document.documentElement.scrollWidth <= document.documentElement.clientWidth")).stdout.trim();
  assert.equal(viewport, "true");
  console.log("PASS restart is limited to its row and the mobile viewport has no horizontal overflow");

  const context = { workspaceId: ready.id, organizationId, userId: accountId };
  const returnTo = "/?workspace=old#old-session";
  await browser("open", workbenchReconnectUrl(server.url.href, { ...context, originId: crypto.randomUUID() }, returnTo));
  await wait("原设备已重新绑定");
  assert.equal(calls.length, 0);
  await browser("open", workbenchReconnectUrl(server.url.href, { ...context, originId }, returnTo));
  await wait("原生工作台夹具");
  assert.deepEqual(calls, [{ returnTo, expectedOriginId: originId }]);
  console.log("PASS local tab recovery cannot silently cross a binding generation");

  const localUrl = workbenchReconnectUrl(server.url.href, { ...context, originId, mode: "local" }, returnTo);
  ready.allowedActions.pop();
  for (const [unavailable, reason] of [["launcher", "升级启动器"], ["runtime", "升级运行包"],
    ["unavailable", "本机入口暂不可用，请使用普通「打开」。"]]) {
    ready.localOpenUnavailable = unavailable;
    await browser("open", localUrl);
    await wait(reason);
    const old = (await browser("snapshot")).stdout;
    assert(!old.includes('button "在本机打开"'));
    assert(!old.includes("更新并重启"));
    if (unavailable === "launcher") {
      await click("管理「办公室 Mac」");
      await wait(downloadLabel);
      assert((await browser("snapshot")).stdout.includes("3. 重启并更新"));
      await click("返回工作台");
      await drawerClosed();
    }
  }
  assert.equal(calls.length, 1);
  ready.allowedActions.push("openLocal");
  delete ready.localOpenUnavailable;
  signedIn = false;
  await browser("open", localUrl);
  await wait("登录工作台");
  await browser("fill", 'input[type="email"]', account.email);
  await browser("fill", 'input[type="password"]', "fixture-password");
  await click("登录工作台");
  await wait("本机工作台夹具");
  assert.deepEqual(calls.slice(1), [{ ...direct, returnTo, expectedOriginId: originId }]);
  console.log("PASS older devices require explicit relay and expired login returns to the original local instance");

  account.platformAdmin = true;
  catalogStatus = 403;
  await browser("open", server.url.origin + "/workbench");
  await wait("需要组织成员身份");
  const membership = (await browser("snapshot")).stdout;
  assert(membership.includes("请切换到已加入的组织"));
  assert(!membership.includes("尚未为你分配"));
  assert(!/button "重\s*试/.test(membership));
  assert(!membership.includes('button "连接本地 DSH"'));

  catalogStatus = 503;
  await browser("reload");
  await wait("工作台服务暂不可用");
  catalogStatus = 200;
  await click("重试加载本地工作台");
  await wait("办公室 Mac");
  console.log("PASS missing membership shows next steps, and temporary failures remain retryable");
} catch (error) {
  console.error((await browser("snapshot").catch(() => ({ stdout: "" }))).stdout.split("\n")
    .filter(line => !line.includes(issuedCode) && !line.includes("/bootstrap.")).join("\n"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  await loopback.stop(true);
  await server?.stop(true);
  await rm(dir, { recursive: true, force: true });
}
