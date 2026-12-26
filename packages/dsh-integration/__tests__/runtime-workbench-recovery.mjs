import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createWorkbench } from "../../../app/server/workbench/gateway.ts";
import { illustrated, standard } from "../../../app/web/src/__tests__/theme-fixture.ts";
import { workbenchReply } from "./workbench-reply.mjs";

const [artifacts, output] = process.argv.slice(2);
assert(artifacts && output, "Supply built DSH artifacts and screenshot directories");
await mkdir(output, { recursive: true });
const run = promisify(execFile);
const container = "mothership-recovery-" + crypto.randomUUID();
const session = container;
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", resolve("app/web/src/__tests__/chinese-browser.js"), ...args], { timeout: 45000 });
const evaluate = async code => JSON.parse((await browser("--json", "eval", code)).stdout).data.result;
const workspaceId = crypto.randomUUID(), organizationId = crypto.randomUUID(), userId = crypto.randomUUID(), memberId = crypto.randomUUID();
const actor = { userId, email: "recovery@example.test", name: "恢复测试成员", permissions: {}, platformRoles: [] };
const target = { instanceId: crypto.randomUUID(), providerId: "native", memberId, expiresAt: new Date(Date.now() + 3600000) };
const workspace = { id: workspaceId, organizationId, memberId, state: "ready", operation: null, retained: false, expiresAt: target.expiresAt.toISOString() };
let workbench, gateway, workspaceOrigin;
const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const enterprise = { name: "协作工作台".repeat(8), title: "协作中心", preset: "ocean", logo };
let brand = enterprise, theme = null, restarting = false;
const consoleServer = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const url = new URL(request.url), path = url.pathname;
  if (path === "/api/console-extensions/catalog") return workbenchReply([]);
  if (path === "/api/console-extensions/appearance") return workbenchReply(brand);
  if (path === "/api/console-extensions/theme") return workbenchReply({ choices: [], theme });
  if (path === "/api/me") return workbenchReply(actor);
  if (path === "/api/account-sessions") return workbenchReply([]);
  if (path === "/api/organizations") return workbenchReply([{ id: organizationId, name: "恢复测试组织", active: true, role: "member",
    permissions: { "workspace.read": "self", "workspace.open": "self", "workspace.start": "self" } }]);
  if (path.endsWith("/sandboxes/mine")) return workbenchReply(workspace);
  if (path.endsWith("/connect")) {
    const response = await workbench.plugin.handle(request);
    assert.equal(response.status, 200);
    return workbenchReply(await response.json());
  }
  if (path.startsWith("/api/")) return workbenchReply(null);
  const file = Bun.file(resolve("app/web/dist", path === "/workbench" || path === "/" ? "index.html" : path.slice(1)));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
} });
const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = portProbe.port;
await portProbe.stop(true);
async function until(check, description, limit = 45000) {
  const deadline = Date.now() + limit;
  do { if (await check()) return; await sleep(150); } while (Date.now() < deadline);
  throw Error("Missing " + description);
}
async function nativeReady() {
  return evaluate(`(() => {
    // The previous onboarding dialog can remain visible and disabled while the next one opens.
    for (const [prompt, label] of [["预览版说明", "继续"], ["添加一个 API Key", "稍后配置"]]) {
      if (!document.body?.innerText.includes(prompt)) continue;
      [...document.querySelectorAll("button:enabled")].find(button => button.innerText.trim() === label)?.click();
      return false;
    }
    return !!document.querySelector(".ms-dsh-recovery[hidden]");
  })()`);
}
try {
  // Use the same VM-visible mount root as the built plugins, even from a temporary checkout.
  const probe = resolve(artifacts, "native-recovery-host.mjs");
  await copyFile(new URL("./native-recovery-host.mjs", import.meta.url), probe);
  await run("docker", ["run", "-d", "--rm", "--name", container, "-p", "127.0.0.1::3091",
    "-e", "PROBE_CONSOLE_URL=" + consoleServer.url.origin,
    "-v", resolve(artifacts, "workbench") + ":/opt/mothership/workbench:ro",
    "-v", resolve(artifacts, "appearance") + ":/opt/mothership/appearance:ro",
    "-v", probe + ":/probe.mjs:ro",
    "--entrypoint", "node", process.env.CLOUD_DSH_TEST_IMAGE ?? "mothership-dsh:0.1.0", "/probe.mjs"]);
  const mapping = (await run("docker", ["port", container, "3091/tcp"])).stdout.trim();
  const clusterUrl = new URL("http://" + mapping);
  await until(async () => (await fetch(new URL("/__probe/control", clusterUrl)).catch(() => null))?.ok, "native DSH readiness");
  const initialize = () => {
    workbench = createWorkbench({ platformOrigin: consoleServer.url, identity: { actor: async headers => headers.get("cookie")?.includes("identity=fixture") ? actor : null },
      appearance: () => brand,
      workbenchAppearance: async id => ({ brand, theme: id === userId ? theme : null }),
      cloudRelease: { consoleOrigin: consoleServer.url.origin,
        descriptor: { format: 1, bootstrapApi: 1, dshVersion: "1.0.0", sha256: "a".repeat(64), bytes: 42 } },
      workspaces: { ownedTarget: async (current, org, id) => current.userId === userId && org === organizationId && id === workspaceId ? target : null,
        ownedConnection: async (current, org, id) => current.userId === userId && org === organizationId && id === workspaceId ?
          { target: restarting ? null : target } : null,
        adminTarget: async () => { throw Error("Not used"); } },
      cluster: { url: clusterUrl, key: "fixture" }, relaySecret: "fixture-relay", domain: "localhost", port, secure: false,
      viewer: async () => Response.json({ name: actor.name, email: actor.email, organizationName: "恢复测试组织" }) });
    gateway = workbench.start({ hostname: "127.0.0.1", port });
    workspaceOrigin = `http://${workspaceId}.localhost:${port}`;
  };
  initialize();
  const control = async value => {
    return (await (await fetch(new URL("/__probe/control?down=" + Number(value), clusterUrl))).json());
  };
  await browser("open", consoleServer.url.origin + "/workbench");
  await browser("cookies", "set", "identity", "fixture", "--url", consoleServer.url.origin, "--httpOnly");
  await browser("cookies", "set", "identity", "fixture", "--url", "http://localhost", "--httpOnly");
  await browser("wait", "--text", "打开 DSH 工作台");
  await browser("find", "role", "button", "click", "--name", "打开 DSH 工作台", "--exact");
  await browser("tab", "t2");
  await until(async () => (await browser("get", "url")).stdout.includes(workspaceOrigin), "initial browser handoff");
  await browser("wait", "--text", "预览版说明");
  await until(nativeReady, "native recovery contribution and initial readiness");
  await until(() => evaluate('document.querySelector(".ms-dsh-account-name")?.textContent === "恢复测试成员"'), "bound account");
  const brandState = () => evaluate(`({
    name: document.querySelector(".ms-dsh-brand-name")?.textContent,
    title: document.title,
    icon: [...document.querySelectorAll('link[rel="icon"]')].at(-1)?.href,
    token: getComputedStyle(document.documentElement).getPropertyValue("--ms-brand")
  })`);
  const selected = await brandState();
  assert.equal(selected.name, enterprise.name);
  assert(selected.title.includes(enterprise.title + "(" + actor.name + ")"));
  assert.equal(selected.icon, logo);
  brand = null;
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await until(async () => (await brandState()).name === "Mothership", "built-in brand restored");
  const restored = await brandState();
  assert.notEqual(restored.icon, logo);
  assert.notEqual(selected.token, restored.token);
  assert(restored.title.includes("Mothership(" + actor.name + ")"));
  brand = enterprise;
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await until(async () => (await brandState()).name === enterprise.name, "selected brand restored");
  for (const contribution of [illustrated, standard, null]) {
    theme = contribution;
    await evaluate('window.dispatchEvent(new Event("focus"))');
    await until(async () => {
      const state = await brandState();
      return state.name === enterprise.name && (theme ? state.token.includes(theme.light.brand) : state.token === selected.token);
    }, "managed theme selection or revocation");
    if (theme === illustrated) {
      await until(() => evaluate('document.querySelector(".ms-dsh-theme-scene")?.naturalWidth > 0'), "native hero image");
      for (const [width, height] of [[1440, 900], [390, 844], [320, 640], [1280, 600]]) {
        await browser("set", "viewport", String(width), String(height));
        await until(() => evaluate(`innerWidth === ${width} && document.documentElement.scrollWidth <= innerWidth`), "theme viewport " + width);
        await sleep(400);
        const bounds = await evaluate(`(() => {
          const scene = document.querySelector(".ms-dsh-theme-scene").getBoundingClientRect();
          return { width: scene.width, height: scene.height, left: scene.left, right: scene.right };
        })()`);
        await browser("screenshot", join(output, width === 1440 ? "illustrated.png" : "illustrated-" + width + ".png"));
        assert(bounds.width >= Math.min(width * .7, 520) && bounds.height > 0 && bounds.left >= 0 && bounds.right <= width,
          "native panorama must fit the conversation at " + width + " " + JSON.stringify(bounds));
      }
      await browser("set", "viewport", "1440", "900");
    } else assert.equal(await evaluate('!!document.querySelector(".ms-dsh-theme-scene")'), false);
  }
  console.log("PASS native theme selection, artwork and withdrawal");
  console.log("PASS native brand refresh, title, favicon, palette and fallback without reloading");
  assert.equal(await evaluate("window.opener === null"), true);
  await browser("tab", "t1");
  assert.equal((await browser("get", "url")).stdout.trim(), consoleServer.url.origin + "/workbench");
  await browser("tab", "t2");
  const openAccount = async () => {
    await until(nativeReady, "onboarding settled after focus");
    await until(() => evaluate(`(() => {
      const button = document.querySelector(".ms-dsh-account-trigger");
      if (!button) return false;
      const r = button.getBoundingClientRect();
      return r.left >= 0 && r.width > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("button") === button;
    })()`), "visible account menu trigger");
    if (!await evaluate('!!document.querySelector(".ms-dsh-account-menu:popover-open")'))
      await browser("find", "role", "button", "click", "--name", "恢复测试成员，账号菜单", "--exact");
    await browser("wait", ".ms-dsh-account-menu:popover-open");
  };
  await openAccount();
  await browser("click", ".ms-dsh-account-menu:popover-open a");
  await browser("tab", "t3");
  assert.equal(new URL((await browser("get", "url")).stdout.trim()).origin, consoleServer.url.origin);
  assert.equal(await evaluate("window.opener === null"), true);
  await browser("tab", "close", "t3");
  await browser("tab", "t2");
  await browser("click", "[data-sidebar-toggle]");
  await until(() => evaluate('!document.querySelector(".ms-dsh-account-name")'), "collapsed account avatar");
  await openAccount();
  assert(await evaluate('document.querySelector(".ms-dsh-account-menu:popover-open").getBoundingClientRect().width >= 200'), "menu escapes the collapsed rail");
  await browser("click", ".ms-dsh-account-trigger");
  await browser("click", "[data-sidebar-toggle]");
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await browser("set", "viewport", String(width), String(height));
    if (width < 500) {
      await browser("wait", 'button[aria-label="打开侧边栏"]');
      await browser("find", "role", "button", "click", "--name", "打开侧边栏", "--exact");
    }
    // The expanding desktop rail also clips the account trigger until the transition finishes.
    await evaluate('Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)).then(() => true)');
    await until(nativeReady, "native layout and onboarding settled");
    await openAccount();
    await browser("screenshot", join(output, `account-${width}.png`));
    await browser("find", "role", "button", "click", "--name", "重启 DSH", "--exact");
    await browser("wait", "--text", "确认重启");
    await until(() => evaluate('(() => { const r = document.querySelector(".ms-dsh-restart-dialog[open]")?.getBoundingClientRect(); return !!r && r.width > 0 && r.left >= 0 && r.right <= innerWidth; })()'), "restart confirmation fits viewport " + width, 5000);
    await browser("screenshot", join(output, `restart-${width}.png`));
    await browser("find", "role", "button", "click", "--name", "取消", "--exact");
  }
  await browser("set", "viewport", "1440", "900");
  await until(() => evaluate('innerWidth === 1440 && !!document.querySelector("[data-sidebar-toggle]")'), "desktop rail after mobile");
  await evaluate('Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)).then(() => true)');
  await openAccount();
  await evaluate('window.__beforeRestart = true; history.replaceState(null, "", "#restart-return")');
  await browser("find", "role", "button", "click", "--name", "重启 DSH", "--exact");
  await browser("wait", "--text", "确认重启");
  await browser("find", "role", "button", "click", "--name", "确认重启", "--exact");
  await until(() => evaluate('!window.__beforeRestart && location.hash === "#restart-return" && !!document.querySelector(".ms-dsh-restart:not(:disabled)")'), "fresh native page after member DSH restart", 60_000);
  await until(nativeReady, "new native Host connected");
  console.log("PASS member restart, ready Host and reloaded native client on the original URL");
  assert(await evaluate('!document.querySelector(".ms-dsh-recovery button")'), "healthy connections have no manual reconnect action");
  await evaluate('window.__recoveryProbe="same-page";history.replaceState(null,"",location.pathname+"#recovery-return")');
  await control(true);
  await until(() => evaluate('document.querySelector(".ms-dsh-recovery-status")?.textContent.includes("正在重新连接")'), "native disconnect recognition");
  assert(await evaluate('!document.querySelector(".ms-dsh-recovery button")'), "automatic recovery has no manual reconnect action");
  restarting = true;
  theme = illustrated;
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await until(() => evaluate('!document.title.includes("恢复测试成员")'), "account unavailable during restart");
  assert.equal((await brandState()).name, enterprise.name);
  await sleep(7000);
  restarting = false;
  await control(false);
  await until(() => evaluate('!document.querySelector(".ms-dsh-recovery-status")'), "automatic native recovery");
  assert.equal(await evaluate("window.__recoveryProbe"), "same-page");
  assert(await evaluate('!document.querySelector(".ms-dsh-recovery button")'), "successful recovery keeps the manual action hidden");
  console.log("PASS native generation loss, bounded retries and recovery without reloading");
  await until(() => evaluate('document.querySelector(".ms-dsh-theme-scene")?.naturalWidth > 0 && document.title.includes("恢复测试成员")'),
    "restored theme and account on the original page after restart");
  console.log("PASS appearance and account recover after an authorized cloud restart");
  // A gateway restart drops only its process-local ticket, while the original platform login remains valid.
  await gateway.stop();
  initialize();
  await until(() => evaluate('document.querySelector(".ms-dsh-recovery button")?.title.includes("工作台访问已失效")'), "401 terminates native retries");
  await until(async () => (await brandState()).name === "Mothership" && await evaluate('!document.querySelector(".ms-dsh-theme-scene")'),
    "denied connection removes prior brand and theme without a focus event");
  await until(() => evaluate('!document.title.includes("恢复测试成员") && !document.querySelector(".ms-dsh-account-name")?.textContent.includes("恢复测试成员")'),
    "denied connection removes the old account without a focus event");
  assert(await evaluate('!!document.querySelector(".ms-dsh-recovery button")'), "authorization failure exposes manual recovery");
  assert(await evaluate('document.querySelector(".ms-dsh-recovery").innerText.trim() === "重新连接" && document.querySelector(".ms-dsh-recovery").getBoundingClientRect().bottom <= document.querySelector(".ms-dsh-account-trigger").getBoundingClientRect().top'), "one recovery row above the account");
  for (const [width, height] of [[1440, 900], [390, 844], [320, 720]]) {
    await browser("set", "viewport", String(width), String(height));
    await browser("screenshot", join(output, `denied-${width}.png`));
    assert(await evaluate("document.documentElement.scrollWidth <= innerWidth"), "recovery does not overflow the viewport");
  }
  await browser("set", "viewport", "1440", "900");
  // The responsive sidebar can remain collapsed after the mobile checks.
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  if (await evaluate(`!!document.querySelector('button[aria-label="打开侧边栏"]')?.getClientRects().length`))
    await browser("find", "role", "button", "click", "--name", "打开侧边栏", "--exact");
  await until(() => evaluate(`(() => {
    const button = document.querySelector(".ms-dsh-recovery button");
    if (!button) return false;
    const r = button.getBoundingClientRect();
    return r.left >= 0 && r.width > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("button") === button;
  })()`), "desktop reconnect action");
  await browser("find", "role", "button", "click", "--name", "重新连接工作台", "--exact");
  await until(async () => (await browser("get", "url")).stdout.trim() === workspaceOrigin + "/#recovery-return", "reauthorized browser handoff preserving the original path");
  await until(nativeReady, "native ready after handoff");
  await until(() => evaluate('document.querySelector(".ms-dsh-theme-scene")?.naturalWidth > 0'), "theme restored after fresh handoff");
  console.log("PASS gateway restart → 401 → explicit reconnect → console identity check → fresh handoff");
  if (!process.argv.includes("--skip-deadline")) {
    await control(true);
    await until(() => evaluate('!!document.querySelector(".ms-dsh-recovery-status")'), "second native disconnect");
    console.log("Checking the real 180-second recovery deadline");
    await until(() => evaluate('document.querySelector(".ms-dsh-recovery button")?.title.includes("自动重连失败")'), "wall-clock deadline", 185000);
    assert(await evaluate('!!document.querySelector(".ms-dsh-recovery button")'), "the retry deadline exposes manual recovery");
    await evaluate('window.dispatchEvent(new Event("online"));window.dispatchEvent(new Event("focus"))');
    assert(await evaluate('document.querySelector(".ms-dsh-recovery button")?.title.includes("自动重连失败")'));
    await browser("screenshot", join(output, "exhausted-desktop.png"));
    console.log("PASS expired recovery remains terminal after online/focus events");
  }
} catch (error) {
  console.error("Client state", await evaluate(`({
    appearance: document.documentElement.dataset.mothershipAppearance, managed: !!window.__MOTHERSHIP_WORKBENCH__?.consoleUrl,
    plugins: window.__DSH_BOOT__?.entries?.map(row => row.id).filter(name => name.startsWith("@mothership/")),
    workbench: performance.getEntriesByType("resource").filter(row => row.name.includes("/api/v1/workbench/")).map(row => [new URL(row.name).pathname, row.responseStatus])
  })`).catch(() => null));
  console.error("Browser state:", await evaluate('({hidden:document.hidden,status:document.querySelector(".ms-dsh-recovery-status")?.textContent,requests:performance.getEntriesByType("resource").filter(row=>row.name.includes("/api/")).slice(-8).map(row=>({path:new URL(row.name).pathname,status:row.responseStatus}))})').catch(() => null));
  console.error("Native fixture:", (await run("docker", ["logs", container, "--tail", "15"]).catch(() => ({ stdout: "", stderr: "" }))));
  await browser("find", "role", "button", "click", "--name", "Show Error", "--exact").catch(() => {});
  console.error((await browser("snapshot").catch(() => ({ stdout: "Snapshot unavailable" }))).stdout);
  await browser("screenshot", join(output, "failure.png")).catch(() => {});
  throw error;
} finally {
  await browser("close").catch(() => {});
  await gateway?.stop();
  await consoleServer.stop(true);
  await run("docker", ["rm", "-f", container]).catch(() => {});
}
