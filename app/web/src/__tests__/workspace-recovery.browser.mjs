import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { createServer } from "vite";

const execute = promisify(execFile);
const session = "workspace-recovery-" + process.pid;
const server = await createServer({ root: resolve(import.meta.dirname, "../.."),
  configFile: resolve(import.meta.dirname, "../../vite.config.ts"), server: { host: "127.0.0.1", port: 0, hmr: false } });
await server.listen();
const url = "http://127.0.0.1:" + server.httpServer.address().port + "/src/__tests__/workspace-recovery.html";
const browser = async (...args) => (await execute("agent-browser", ["--session", session, ...args], { timeout: 25000 })).stdout.trim();
const evaluate = async source => JSON.parse(await browser("eval", "-b", Buffer.from(source).toString("base64")));
const wait = source => browser("wait", "--fn", source);
const click = text => browser("find", "text", text, "click", "--exact");
const checkboxes = "Array.from(document.querySelectorAll('.ant-modal input[type=checkbox]'))";
const fits = async () => assert(await evaluate(`[...document.querySelectorAll('.ant-modal, .ms-recovery-list, .ms-recovery-footer')].every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().bottom <= innerHeight)`));
try {
  for (const width of [1280, 390]) {
    await browser("set", "viewport", String(width), width === 390 ? "844" : "900");
    await browser("open", url);
    await click("恢复实例");
    await wait(checkboxes + ".length===10 && !document.getAnimations().some(a=>a.playState==='running')");
    assert(await evaluate(checkboxes + ".every(el=>el.checked)"));
    await fits();
    await browser("screenshot", "/tmp/ms-recovery-" + width + ".png");
    await click("节点 A");
    assert(await evaluate(checkboxes + "[0].indeterminate"));
    await click("林悦");
    assert(await evaluate(checkboxes + "[2].indeterminate"));
    await click("默认池");
    assert(await evaluate(checkboxes + ".every(el=>el.checked)"));
    await click("节点 A");
    await evaluate("window.selectLanguage('en-US'); true");
    await wait("document.body.innerText.includes('Recover (2)')");
    await fits();
    assert.equal(await evaluate("window.calls.length"), 1);
    await click("Recover (2)");
    await wait("document.body.innerText.includes('Retry failed items only')");
    assert.equal(await evaluate("window.calls.filter(s=>s.includes('/2/readiness?')).length"), 3);
    await fits();
    await evaluate("window.selectLanguage('zh-CN'); true");
    await wait("document.body.innerText.includes('仅重试失败项')");
    assert.deepEqual(await evaluate("window.calls.filter(s=>s.startsWith('POST')).map(s=>s.split('/')[4])"), ["2","3"]);
    await click("仅重试失败项");
    await wait("document.body.innerText.includes('已恢复 2 个')");
    assert.deepEqual(await evaluate("window.calls.filter(s=>s.startsWith('POST')).map(s=>s.split('/')[4])"), ["2","3","3"]);
    console.log("PASS", width, "selection, locale, layout, partial failure and retry");
  }
  await browser("open", url);
  await click("恢复实例");
  await wait(checkboxes + ".length===10 && !document.getAnimations().some(a=>a.playState==='running')");
  await click("全选 · 成员");
  await click("陈思远");
  await click("确认恢复（1）");
  await wait("document.body.innerText.includes('仅重试失败项')");
  assert.equal(await evaluate("window.calls.filter(s=>s.includes('/1/readiness?')).length"), 1);
  console.log("PASS readiness permission denial stops immediately");
  await browser("open", url + "?timeout");
  await click("恢复实例");
  await wait(checkboxes + ".length===10 && !document.getAnimations().some(a=>a.playState==='running')");
  await click("全选 · 成员");
  await click("林悦");
  const started = Date.now();
  await click("确认恢复（1）");
  await wait("window.calls.some(s=>s.includes('/0/readiness?'))");
  // The browser CLI timeout is shorter than the real 30-second readiness deadline.
  await new Promise(resolve => setTimeout(resolve, 20000));
  await wait("document.body.innerText.includes('工作台连接超时')");
  assert(Date.now() - started >= 29000 && Date.now() - started < 36000);
  assert.equal(await evaluate("window.calls.filter(s=>s.startsWith('POST')).length"), 1);
  console.log("PASS stalled readiness request is aborted without replaying start");
  for (const query of ["denied","tool"]) {
    await browser("open", url + "?" + query);
    await wait("document.querySelector('.ms-page') !== null");
    assert.equal(await evaluate("document.body.innerText.includes('恢复实例')"), false);
  }
  await browser("open", url + "?empty&partial");
  await click("恢复实例");
  await wait("document.body.innerText.includes('暂无可恢复的实例') && document.body.innerText.includes('Offline')");
  console.log("PASS access, tool isolation and incomplete scans");
} catch (error) {
  console.error(await browser("snapshot", "-i"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.close();
}
