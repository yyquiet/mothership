import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Run against the isolated real-component preview with ?historyChoices; never submits or changes platform data.
const session = process.argv[2];
assert(session, "Pass an isolated historyChoices preview browser session");
const exec = promisify(execFile);
const browser = async (...args) => (await exec("agent-browser", ["--session", session, ...args], { timeout: 30000 })).stdout.trim();
const evaluate = async source => JSON.parse(await browser("--json", "eval", source)).data.result;
const button = name => browser("find", "role", "button", "click", "--name", name, "--exact");
await button("新建投稿");
for (const index of [0, 1, 2, 0, 2, 1, 0]) {
  await browser("find", "nth", String(index), 'dialog[open] input[name="author-target"]', "click");
  await browser("snapshot", "-i");
  if (await evaluate('!![...document.querySelectorAll("dialog[open] button")].find(node=>node.textContent==="确认更换")'))
    await button("确认更换");
  const expected = ["@team/withdrawn-bundle", "@team/plugin-two", "@team/plugin-three"][index];
  const selected = await evaluate('document.querySelector("dialog[open] input[name=author-target]:checked")?.closest("label")?.textContent');
  assert(selected?.includes(expected), `selection must return to ${expected}; got ${selected}`);
  const name = await evaluate('document.querySelector(".mp-identity-fields input")?.value');
  assert.equal(name, ["已撤回组合", "已发布插件二", "已发布插件三"][index]);
}
await button("下一步：准备版本");
assert.equal(await evaluate('document.querySelector(".mp-version-fields input[placeholder*=例如]")?.value'), "1.0.0");
await button("检查完整 Bundle");
await browser("wait", "--fn", '!!document.querySelector("dialog[open] textarea")');
assert.equal(await evaluate('document.querySelector("dialog[open] textarea")?.value'), "撤回后继续修改的说明");
console.log("PASS: withdrawn → published → published → withdrawn remains selectable and restores its own candidate fields.");
