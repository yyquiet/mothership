import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

// Use an isolated, signed-in native submissions tab with a rejected row, a built project and one lost PUT receipt.
const [session, output, project] = process.argv.slice(2);
assert(session && output && project, "Pass an isolated author browser session, evidence directory and project label");
await mkdir(output, { recursive: true });
const exec = promisify(execFile);
const browser = async (...args) =>
  (await exec("agent-browser", ["--session", session, ...args], { timeout: 30000 })).stdout.trim();
const evaluate = async (source) => JSON.parse(await browser("--json", "eval", source)).data.result;
const button = (name) => browser("find", "role", "button", "click", "--name", name, "--exact");
const tab = (name) => browser("find", "role", "tab", "click", "--name", name, "--exact");
const until = (source) => browser("wait", "--fn", source);
const visible = (text) => until("document.body.innerText.includes(" + JSON.stringify(text) + ")");
const capture = (name) => browser("screenshot", join(output, name + ".png"));
const form = () =>
  evaluate('[...document.querySelectorAll(".mp-author-grid input,.mp-author-grid textarea")].map(node=>node.value)');
await visible("已驳回");
await button("查看投稿");
await visible("重新提交");
await button("重新提交");
await button("选择项目");
await visible(project);
await button(project);
await until('!!document.querySelector(".mp-files li")');
await button("使用这个项目");
await browser("find", "label", "插件名称", "fill", "重新投稿的周报助手");
await browser("find", "label", "本次更新说明", "fill", "重提后补充季度说明并保留所选项目。");
const before = await form();
assert.equal(before[0], "重新投稿的周报助手");
assert(before[1] && before[2]);
assert.match(before[3], /季度/);
await tab("企业插件");
await tab("我的投稿");
await until('!!document.querySelector(".mp-author-grid textarea")');
const after = await form();
await writeFile(join(output, "resubmission-draft.json"), JSON.stringify({ before, after }));
await capture("returned-draft");
assert.deepEqual(after, before, "the rejected source, selected package and edited fields survive native tab remount");
await button("提交审核");
await visible("提交此版本审核");
await evaluate('[...document.querySelectorAll("dialog[open] button")].find(b=>b.textContent==="提交审核").click()');
await visible("未收到成功回执");
await capture("claimed-unconfirmed");
await evaluate("window.__authorTestNow=Date.now;Date.now=()=>window.__authorTestNow()+11*60_000;true");
try {
  await button("重试");
  await visible("投稿已进入待审核");
  await until('!document.querySelector("dialog[open]")');
  await capture("reconciled-pending");
  const rows = await evaluate(
    'fetch("/_mothership/plugins/submissions").then(r=>r.json()).then(rows=>rows.map(({id,name,notes,status})=>({id,name,notes,status})))',
  );
  assert(rows.some((row) => row.status === "rejected"));
  assert(rows.some((row) => row.status === "pending" && row.name === before[0] && row.notes === before[3]));
  await writeFile(join(output, "author-rows.json"), JSON.stringify(rows));
} finally {
  await evaluate("Date.now=window.__authorTestNow;delete window.__authorTestNow;true");
}
console.log("PASS rejected draft survives native tab remount and a fast browser reconciles the active claimed upload.");
