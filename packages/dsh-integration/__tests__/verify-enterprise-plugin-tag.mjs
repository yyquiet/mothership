import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { nativeBrowserProxy } from "./native-browser-proxy.mjs";

const [container, output] = process.argv.slice(2);
assert(container && output, "Pass a disposable native market container and screenshot directory");
await mkdir(output, { recursive: true });
const run = promisify(execFile);
const { browser, close, url } = await nativeBrowserProxy(container, 3091, "/tmp/d1-probe-session");
const evaluate = async code => JSON.parse((await browser("--json", "eval", code)).stdout).data.result;
const button = name => browser("find", "role", "button", "click", "--name", name, "--exact");
async function until(check, description) {
  for (let i = 0; i < 80; i++) { if (await check()) return; await sleep(100); }
  throw Error("Missing " + description);
}
const scenario = value => run("docker", ["exec", container, "node", "-e",
  'require("node:fs").writeFileSync("/tmp/d1-probe-scenario.json",process.argv[1])', JSON.stringify(value)]);
const opened = () => evaluate('document.querySelector(".mp-enterprise-info")?.matches(":popover-open") === true');
const openDetail = () => evaluate('document.querySelector(\'button[aria-label="查看 @mothership/dsh-plugins"]\')?.click()');
try {
  await scenario({});
  const tabs = JSON.parse((await browser("--json", "tab")).stdout).data.tabs;
  const nativeTab = tabs.find(tab => tab.url === url + "/");
  assert(nativeTab);
  await browser("tab", "new", "about:blank");
  const staging = JSON.parse((await browser("--json", "tab")).stdout).data.tabs.find(tab => tab.url === "about:blank");
  const activate = async () => { await browser("tab", staging.tabId); await browser("tab", nativeTab.tabId); };
  await activate();
  await until(async () => {
    const body = await evaluate("document.body.innerText");
    if (body.includes("预览版说明")) await button("继续");
    else if (body.includes("添加一个 API Key")) await button("稍后配置");
    else if (await evaluate('!!document.querySelector(".mp-enterprise-tag")')) return true;
    else if (body.includes("内置插件配置")) await openDetail();
    else await button("插件");
    return false;
  }, "native managed detail");
  console.log("PASS native managed detail opened");
  for (const [width, height] of [[1440, 900], [1280, 720], [768, 1024], [390, 844], [320, 720]]) {
    await browser("set", "viewport", String(width), String(height));
    // Chromium can background the page after closing a native top-layer panel in headless mode.
    await activate();
    await until(() => evaluate('document.querySelectorAll(".mp-enterprise-info dl>div").length === 4'), "ready management facts");
    await browser("hover", ".mp-enterprise-tag");
    await until(opened, "hover popover");
    await until(() => evaluate('document.querySelector(".mp-enterprise-tag").getAttribute("aria-expanded") === "true"'), "expanded state");
    const geometry = await evaluate(`(() => {
      const tag=document.querySelector('.mp-installed').getBoundingClientRect();
      const pop=document.querySelector('.mp-enterprise-info').getBoundingClientRect();
      const control=document.querySelector('[role="switch"][aria-label="启用 @mothership/dsh-plugins"]');
      const rect=control.getBoundingClientRect();
      return {tagWidth:tag.width,left:pop.left,right:pop.right,top:pop.top,bottom:pop.bottom,
        switchVisible:rect.width>0 && rect.left>=0 && rect.right<=innerWidth,
        duplicate:Array.from(document.querySelectorAll('button')).some(b=>/(开启|关闭)企业插件/.test(b.innerText)),
        rows:document.querySelectorAll('.mp-enterprise-info dl>div').length};
    })()`);
    assert(geometry.tagWidth < 100 && geometry.switchVisible && !geometry.duplicate);
    assert(geometry.left >= 0 && geometry.right <= width && geometry.top >= 0 && geometry.bottom <= height);
    assert.equal(geometry.rows, 4);
    await browser("hover", ".mp-enterprise-info");
    assert(await opened(), "pointer may enter the panel without closing it");
    await browser("screenshot", join(output, "native-popover-" + width + ".png"));
    await browser("press", "Escape");
    await until(async () => !(await opened()), "Escape dismissal");
    await browser("click", ".mp-enterprise-tag");
    await until(opened, "touch/click popover");
    await browser("click", "h3");
    await until(async () => !(await opened()), "outside-click dismissal");
    console.log("PASS viewport", width);
  }
  await activate();
  await scenario({ nativeEnabled: false, observed: "unknown", runningVia: ["@ly/workspace-file-plus"] });
  await until(() => evaluate('document.querySelector(".mp-enterprise-info").textContent.includes("@ly/workspace-file-plus")'), "shared component facts");
  await browser("focus", ".mp-enterprise-tag");
  await browser("press", "Enter");
  await until(opened, "keyboard activation");
  await browser("screenshot", join(output, "shared-components.png"));
  await scenario({ ledger: 503 });
  await until(() => evaluate('document.querySelector(".mp-enterprise-info").textContent.includes("重试")'), "read retry");
  await browser("focus", ".mp-enterprise-info button");
  await browser("press", "Escape");
  await until(async () => !(await opened()), "Escape from inner recovery action");
  await sleep(250);
  assert(!(await opened()), "restored tag focus must not reopen the dismissed panel");
  await activate();
  await browser("click", ".mp-enterprise-tag");
  await until(opened, "error panel reopen");
  await scenario({});
  await button("重试");
  await until(() => evaluate('document.querySelector(".mp-enterprise-info").textContent.includes("平台已授权")'), "successful retry");
  await activate();
  await scenario({ ledger: "personal" });
  await until(() => evaluate('!document.querySelector(".mp-installed")'), "personal bundle has no enterprise tag");
  console.log("PASS native enterprise tag: compact header, preserved native switch, structured top-layer panel at five sizes, hover/click/focus/Escape, shared components, failed-read retry and personal cleanup.");
} catch (error) {
  console.log(await evaluate('({hidden:document.hidden,content:document.querySelector(".mp-installed")?.textContent ?? document.body.innerText.slice(-800)})'));
  await browser("screenshot", join(output, "failed-state.png"));
  throw error;
} finally { await close(); }
