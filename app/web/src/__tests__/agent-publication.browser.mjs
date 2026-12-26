import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { createServer } from "vite";

// Run with: node app/web/src/__tests__/agent-publication.browser.mjs
const execute = promisify(execFile);
const session = `agent-publication-${process.pid}`;
const server = await createServer({ root: resolve(import.meta.dirname, "../.."),
  configFile: resolve(import.meta.dirname, "../../vite.config.ts"), server: { host: "127.0.0.1", port: 0, hmr: false } });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const fixture = `${origin}/src/__tests__/agent-publication.html`;

async function browser(...args) {
  const { stdout } = await execute("agent-browser", ["--session", session, ...args], { timeout: 30_000 });
  return stdout.trim();
}
async function evaluate(source) {
  return JSON.parse(await browser("eval", "-b", Buffer.from(source).toString("base64")));
}
const wait = source => browser("wait", "--fn", source);
async function click(name) {
  await wait("!document.getAnimations().some(a => a.playState === 'running')");
  // Closed drawers retain their buttons; select the actual pointer target, not a hidden match.
  const index = await evaluate(`(() => {
    const wanted = ${JSON.stringify(name)}.replace(/\\s/g, '');
    return [...document.querySelectorAll('button')].findIndex(button => {
      if (button.textContent.replace(/\\s/g, '') !== wanted) return false;
      if (!button.getClientRects().length || button.closest('[aria-hidden="true"]')) return false;
      button.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    });
  })()`);
  assert.notEqual(index, -1, `No clickable button: ${name}`);
  await browser("find", "nth", String(index), "button", "click");
}
async function selectTab(name) {
  await wait("!document.getAnimations().some(a => a.playState === 'running')");
  const tab = `[...document.querySelectorAll('.ant-drawer-open [role="tab"]')].find(t => t.textContent.trim().endsWith(${JSON.stringify(name)}) && t.getClientRects().length)`;
  await wait(`!!(${tab})`);
  await browser("eval", `(${tab}).scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" })`);
  // Wait for the live drawer's tab to be reachable after closing the publication modal.
  await wait(`(() => {
    const el = ${tab};
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })()`);
  // Verify the keyboard path on the same visible tab after the pointer hit test.
  await browser("focus", await evaluate(`"#" + CSS.escape((${tab}).id)`));
  await browser("press", "Enter");
  await wait(`[...document.querySelectorAll('[role="tab"]')].some(t => t.textContent.trim().endsWith(${JSON.stringify(name)}) && t.getAttribute('aria-selected') === 'true')`);
}

/** Asserts the actual pointer target and focus, rather than only a visible DOM node or z-index. */
async function assertConfirmationOnTop() {
  await wait("[...document.querySelectorAll('button')].some(b => b.textContent === '确认发布' && !b.disabled)");
  await wait("!document.getAnimations().some(a => a.playState === 'running')");
  const state = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === '确认发布');
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { clickable: button.contains(hit), focusInModal: !!document.activeElement.closest('.ant-modal-wrap'),
      coveringElement: hit?.className };
  })()`);
  assert.equal(state.clickable, true, `Publication confirmation is covered by ${state.coveringElement}`);
  assert.equal(state.focusInModal, true, "Publication confirmation must receive keyboard focus");
}

try {
  for (const [width, height] of [[1440, 900], [1280, 720], [768, 1024], [390, 844], [320, 720]]) {
    await browser("set", "viewport", String(width), String(height));
    await browser("set", "media", width >= 1280 ? "light" : "dark", "reduced-motion");
    for (const entry of ["列表编辑", "新建", "详情编辑", "草稿概览", "版本列表"]) {
      await browser("open", fixture);
      await browser("wait", ".ms-resource-row-button");
      if (entry !== "新建" && width < 880) await browser("click", ".ms-resource-row-button");
      console.log(`Checking ${width}px ${entry}`);
      if (entry === "新建") {
        await click("新建 Agent");
        await browser("find", "label", "名称", "fill", "新建发布验收", "--exact");
        await browser("find", "label", "资源标识", "fill", "new-publication-fixture", "--exact");
        await browser("find", "label", "简介 / 适用场景", "fill", "新建 Agent 的发布确认", "--exact");
        await browser("find", "label", "系统指令", "fill", "新建指令保持不变。", "--exact");
      } else if (entry === "列表编辑") await click("编辑");
      else {
        await click("查看");
        if (entry === "详情编辑") await click("编辑草稿");
        if (entry === "版本列表") await selectTab("版本与草稿");
      }
      await click("检查并发布");
      await assertConfirmationOnTop();
      console.log("  confirmation opened above drawer");
      await browser("fill", "#agent-publish-notes", "回退后仍保留的更新说明");
      await click("返回继续编辑");
      await wait("!!document.querySelector('.ant-drawer-open form') && !document.querySelector('.ant-modal-wrap')");
      console.log("  returned to editor");
      await click("检查并发布");
      await assertConfirmationOnTop();
      console.log("  confirmation reopened above drawer");
      assert.equal(await evaluate("document.querySelector('#agent-publish-notes').value"), "回退后仍保留的更新说明");
      await click("确认发布");
      await wait("document.body.innerText.includes('当前发布') && !document.querySelector('.ant-modal-wrap')");
      await selectTab("版本与草稿");
      assert.equal(await evaluate("document.body.innerText.includes('回退后仍保留的更新说明')"), true);
      console.log(`PASS ${width}px ${entry}: confirm, return to editor, preserve notes, publish`);
    }
  }
  await browser("open", fixture + "?blocked=1");
  await browser("wait", ".ms-resource-row-button");
  await browser("click", ".ms-resource-row-button");
  await click("编辑");
  await click("检查并发布");
  await browser("wait", "--text", "发布检查未通过");
  assert.equal(await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '确认发布').disabled"), true);
  await click("返回继续编辑");
  await wait("!!document.querySelector('.ant-drawer-open form') && !document.querySelector('.ant-modal-wrap')");
  console.log("PASS failed checks block publication and allow returning to the draft");
} catch (error) {
  console.error(await browser("snapshot", "-i"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.close();
}
