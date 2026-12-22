import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Run with plugin-market-ui.preview.ts, using the real native contribution against isolated browser and Host fixtures.
const run = promisify(execFile);
const browser = async (...args) => (await run("agent-browser", ["--session", "export-" + process.pid, ...args])).stdout;
const evaluate = async (code) => JSON.parse(await browser("--json", "eval", code)).data.result;
const url = "http://127.0.0.1:" + (process.env.PORT ?? 4195) + "/?export";
const checkSize = async () => assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"), true);
const checked = () => evaluate("Array.from(document.querySelectorAll('input[type=checkbox]'), el => el.checked)");
const selectLocal = () => browser("find", "role", "checkbox", "check", "--name", "@app/contract-assistant");
const openRecent = async () => {
  await browser("wait", ".me-history");
  await browser("click", ".me-history");
  await browser("wait", "dialog[open] .mp-body");
};
const submit = async (scenario) => {
  await browser("open", url + "&" + scenario);
  await browser("wait", "input[type=checkbox]");
  await browser("fill", "input[maxlength='120']", "Example");
  await selectLocal();
  await browser("click", ".mp-primary");
  await browser("wait", ".me-list");
  await browser("click", ".mp-primary");
};
try {
  for (const width of [390, 1280]) {
    await browser("set", "viewport", String(width), "780");
    await browser("open", url + "&previewError&refreshError");
    await browser("wait", "input[type=checkbox]");
    await browser("fill", "input[maxlength='120']", "Example");
    await selectLocal();
    await browser("click", ".mp-primary");
    await browser("wait", "[role=alert]");
    assert.match(await evaluate("document.querySelector('[role=alert]').innerText"), /@agentclientprotocol\/sdk/);
    await openRecent();
    await browser("wait", "dialog .me-download");
    assert.equal(await evaluate("document.querySelector('dialog [role=alert]') === null"), true);
    await browser("click", "dialog footer button");
    await browser("wait", "dialog [role=alert]");
    assert.doesNotMatch(await evaluate("document.querySelector('dialog').innerText"), /@agentclientprotocol\/sdk/);
    await evaluate("switchLocale()");
    await browser("wait", "--fn", "document.querySelector('dialog').innerText.includes('Refresh')");
    await checkSize();
    await browser("click", "dialog footer button");
    await browser("wait", "--fn", "!document.querySelector('dialog footer button').disabled && !document.querySelector('dialog [role=alert]')");
    await browser("press", "Escape");
    await browser("wait", "[role=alert]");
    assert.match(await evaluate("document.querySelector('[role=alert]').innerText"), /@agentclientprotocol\/sdk/);
    assert.equal(await evaluate("calls.filter(c => c === 'preview').length"), 1);
    await browser("open", url + (width === 390 ? "&theme=dark" : ""));
    await browser("wait", "input[type=checkbox]");
    await checkSize();
    assert.deepEqual(await checked(), [false, false]);
    assert.equal(await evaluate("document.querySelector('.mp-selection-count').innerText"), "0");
    assert.equal(await evaluate("document.querySelector('.me-all').innerText"), "全选");
    assert.equal(await evaluate("!!document.querySelector('dialog[open]')"), false);
    await browser("fill", "input[maxlength='120']", "合同助手");
    assert.equal(await evaluate("document.querySelector('.mp-primary').disabled"), true);
    await selectLocal();
    assert.deepEqual(await checked(), [true, false]);
    await browser("fill", "input[type=search]", "workbench");
    assert.deepEqual(await checked(), [false]);
    await browser("click", ".me-all");
    assert.equal(await evaluate("document.querySelector('.mp-selection-count').innerText"), "2");
    await browser("click", ".me-all");
    await evaluate("switchLocale()");
    await browser("wait", "--fn", "document.querySelector('.me-all').innerText === 'Select all'");
    assert.equal(await evaluate("document.querySelector('input[type=search]').value"), "workbench");
    await evaluate("switchLocale()");
    await browser("click", "input[type=search]");
    await browser("press", "Escape");
    await browser("wait", "--fn", "document.querySelectorAll('input[type=checkbox]').length === 2");
    assert.deepEqual(await checked(), [true, false]);
    await openRecent();
    await checkSize();
    await browser("press", "Escape");
    await browser("wait", "--fn", "!document.querySelector('dialog[open]')");
    await browser("click", "input[type=checkbox]:not(:checked)");
    await evaluate("switchLocale()");
    await browser("wait", "--fn", "document.body.innerText.includes('Check selected plugins')");
    assert.equal(await evaluate("document.querySelector('input').value"), "合同助手");
    await browser("click", ".mp-primary");
    await browser("wait", "--fn", "document.body.innerText.includes('Generate archive')");
    await checkSize();
    assert.equal(await evaluate("document.querySelector('.mp-primary').disabled"), true);
    await browser("click", "input[type=checkbox]");
    await evaluate("switchLocale()");
    await browser("wait", "--fn", "document.body.innerText.includes('生成应用包')");
    assert.equal(await evaluate("document.querySelector('.mp-primary').disabled"), false);
    await browser("click", ".mp-primary");
    await browser("wait", ".me-download");
    assert.equal(
      await evaluate("document.querySelector('.me-download').href.endsWith('/download?binding=fixture')"),
      true,
    );
    assert.deepEqual(await evaluate("calls.filter(c=>['preview','prepare','POST','start','release'].includes(c))"), [
      "preview",
      "prepare",
      "POST",
    ]);
    await checkSize();
    await browser("open", url + "&blocked");
    await browser("wait", ".me-reason");
    assert.equal(await evaluate("document.querySelector('.me-all').disabled"), true);
    assert.deepEqual(await checked(), [false, false]);
    assert.equal(await evaluate("document.querySelectorAll('input[type=checkbox]:disabled').length"), 2);
    assert.match(await evaluate("document.body.innerText"), /插件加载失败/);
    assert.match(await evaluate("document.body.innerText"), /企业版本不可用或未获授权/);
    await browser("fill", "input[maxlength='120']", "Example");
    assert.equal(await evaluate("document.querySelector('.mp-primary').disabled"), true);
    await checkSize();
    await evaluate("switchLocale()");
    await browser("wait", "--fn", "document.body.innerText.includes('The plugin failed to load')");
    assert.match(await evaluate("document.body.innerText"), /access was denied/);
    assert.equal(await evaluate("calls.filter(c => c === 'projects').length"), 1);
    await checkSize();
    await browser("open", url + "&retry=failed");
    await openRecent();
    await browser("wait", "input[type=checkbox]");
    await browser("find", "role", "button", "click", "--name", "重试");
    await browser("wait", "--fn", "document.body.innerText.includes('@app/removed')");
    assert.match(await evaluate("document.querySelector('[role=alert]').innerText"), /@app\/removed.*@app\/broken/);
    await checkSize();
    await evaluate("switchLocale()");
    await browser("wait", "--fn", "document.body.innerText.includes('Retry settings restored')");
    assert.deepEqual(
      await evaluate("Array.from(document.querySelectorAll('.mp-field :is(input,textarea)'), e => e.value)"),
      ["Previous app", "1.2.3", "My notes"],
    );
    assert.deepEqual(await checked(), [false, true, false]);
    await browser("click", ".me-refresh");
    await browser("wait", "--fn", "calls.filter(c => c === 'projects').length === 3");
    assert.deepEqual(await checked(), [false, true, false]);
    await browser("click", ".mp-primary");
    await browser("wait", ".me-list");
    assert.equal(await evaluate("document.querySelector('.mp-primary').disabled"), true);
    await browser("click", "input[type=checkbox]");
    await browser("click", ".mp-primary");
    await browser("wait", ".me-download");
    assert.equal(await evaluate("confirmations[0].input.plugins.length"), 1);
    await checkSize();
  }
  for (const status of ["ready", "deleting", "building"]) {
    await browser("open", url + "&retry=" + status);
    await openRecent();
    await browser("wait", ".me-item button");
    if (status === "building") await browser("find", "role", "button", "click", "--name", "取消");
    await browser("wait", "--fn", "document.body.innerText.includes('重试')");
    await browser("click", ".me-item button");
    await browser("wait", "--fn", "document.body.innerText.includes('@app/removed')");
    assert.deepEqual(await checked(), [false, true, false]);
  }
  await submit("cached");
  await browser("wait", ".me-download");
  assert.deepEqual(await evaluate("calls.slice(-3)"), ["prepare", "POST", "release"]);
  await submit("stale");
  await browser("wait", "[role=alert]");
  assert.ok(!(await evaluate("calls.includes('POST')")));
  assert.equal(await evaluate("document.querySelector('input').value"), "Example");
  await submit("reject");
  await browser("wait", "[role=alert]");
  assert.ok(await evaluate("calls.includes('unprepare')"));
  await browser("click", ".mp-primary");
  await browser("wait", ".me-download");
  for (const scenario of ["unavailable", "lost"]) {
    await submit(scenario);
    await browser("wait", "[role=alert]");
    assert.equal(await evaluate("document.querySelector('.mp-primary').innerText"), "重试");
    await browser("click", ".mp-primary");
    await browser("wait", ".me-download");
    assert.equal(
      await evaluate("confirmations.length === 2 && confirmations[0].previewId === confirmations[1].previewId"),
      true,
    );
    assert.deepEqual(await evaluate("calls.slice(0, calls.lastIndexOf('POST') + 1).slice(-4)"), [
      "prepare",
      "POST",
      "prepare",
      "POST",
    ]);
    assert.ok(!(await evaluate("calls.some(c => ['release','unprepare'].includes(c))")));
  }
  await submit("committed");
  await browser("wait", "[role=alert]");
  await browser("click", ".mp-primary");
  await browser("wait", ".me-fields");
  assert.equal(await evaluate("calls.at(-1)"), "GET");
  await browser("wait", ".me-download");
  assert.equal(await evaluate("confirmations.length"), 1);
  await submit("lost");
  await browser("wait", "[role=alert]");
  await evaluate("leave()");
  assert.ok(!(await evaluate("calls.some(c => ['release','unprepare'].includes(c))")));
  await submit("pending&lost");
  await browser("wait", "--fn", "!!window.finish");
  await evaluate("leave(); finish()");
  await browser("wait", "--fn", "!document.querySelector('.ms-export')");
  assert.ok(!(await evaluate("calls.some(c => ['release','unprepare'].includes(c))")));
  await browser("open", url + "&history");
  await openRecent();
  await browser("wait", "--fn", "document.body.innerText.includes('History 20')");
  assert.equal(await evaluate("document.body.innerText.includes('History 21')"), false);
  assert.equal(await evaluate("document.body.innerText.includes('加载更多')"), true);
  await evaluate("switchLocale()");
  await browser("wait", "--fn", "document.body.innerText.includes('Load more')");
  await browser("find", "role", "button", "click", "--name", "Load more");
  await browser("wait", "--fn", "document.body.innerText.includes('History 21')");
  assert.equal(await evaluate("document.body.innerText.includes('Load more')"), false);
  await browser("open", url + "&quota");
  await openRecent();
  await browser("wait", "[role=alert]");
  assert.match(await evaluate("document.querySelector('[role=alert]').innerText"), /2 GB/);
  await evaluate("switchLocale()");
  await browser("wait", "--fn", "document.querySelector('[role=alert]').innerText.includes('temporary storage quota')");
  assert.match(await evaluate("document.querySelector('[role=alert]').innerText"), /2 GB/);
  await browser("find", "role", "button", "click", "--name", "Retry");
  await browser("wait", "--fn", "document.body.innerText.includes('plugin selection')");
  assert.deepEqual(await checked(), [false, false]);
  await browser("open", url + "&disabled");
  await browser("wait", "--fn", "document.body.innerText.includes('对象存储')");
  assert.equal(await evaluate("calls.includes('projects')"), false);
  await browser("open", url + "&denied");
  await browser("wait", "--fn", "window.calls?.length===1");
  assert.equal(await evaluate("document.querySelector('.ms-export')"), null);
  console.log(
    "PASS: export access, mobile and desktop layout, live locale, selection and enterprise consent, retry, confirmation recovery and download",
  );
} finally {
  await browser("close");
}
