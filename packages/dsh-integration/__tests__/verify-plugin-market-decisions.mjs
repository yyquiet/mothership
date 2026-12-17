import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { nativeBrowserProxy } from "./native-browser-proxy.mjs";
const [container, output] = process.argv.slice(2);
assert(container && output, "Pass a disposable --browser market container and screenshot directory");
await mkdir(output, { recursive: true });
const run = promisify(execFile);
const { browser, url, close } = await nativeBrowserProxy(container, 3091, "/tmp/d1-probe-session");
const evaluate = async (code) => JSON.parse((await browser("--json", "eval", code)).stdout).data.result;
const click = (role, name) => browser("find", "role", role, "click", "--name", name, "--exact");
const button = (name) => click("button", name);
const tab = (name) => click("tab", name);
const area = (selector = ".ms-plugin-market") =>
  evaluate("Array.from(document.querySelectorAll(" + JSON.stringify(selector) + ')).map(e=>e.innerText).join("\\n")');
const screenshot = (file) => browser("screenshot", join(output, file + ".png"));
const scenario = (info) =>
  run("docker", [
    "exec",
    container,
    "node",
    "-e",
    'require("node:fs").writeFileSync("/tmp/d1-probe-scenario.json",process.argv[1])',
    JSON.stringify({ twoEntries: true, ...info }),
  ]);
async function until(check, description) {
  for (let i = 0; i < 55; i++) {
    if (await check()) return;
    await sleep(100);
  }
  throw Error("Missing " + description + "; page " + (await area("body")).slice(-800));
}
const shows = (text, selector) => until(async () => (await area(selector)).includes(text), text);
async function start() {
  await browser("set", "viewport", "1440", "900");
  await until(async () => {
    const body = await area("body");
    if (body.includes("预览版说明")) await button("继续");
    else if (body.includes("开始使用") && body.includes("添加 API Key")) await button("关闭");
    else if (body.includes("内置插件配置")) return true;
    else if (body.includes("插件")) await button("插件");
    return false;
  }, "native installed page");
}
async function openCatalog(flags = {}) {
  await scenario(flags);
  await tab("已安装");
  await tab("企业插件");
  await shows("工作周报助手", ".mp-card");
}
const cardButton = async (label) => {
  const result = await evaluate(
    '(()=>{ const card=[...document.querySelectorAll(".mp-card")].find(e=>e.innerText.includes("工作周报助手")); const b=[...card.querySelectorAll("button")].find(e=>e.innerText===' +
      JSON.stringify(label) +
      "); b?.click();return !!b })()",
  );
  assert(result, label);
};
async function openConfirm(source, update = false) {
  if (source === "detail") {
    await cardButton("查看详情");
    await shows("版本详情", ".mp-drawer");
    await button((update ? "升级到" : "安装") + " v1.1.0");
  } else await cardButton(update ? "升级到 v1.1.0" : "安装");
  await shows(update ? "确认更新插件" : "安装到当前工作台", ".mp-confirm");
}
async function openLedger(flags) {
  await browser("set", "viewport", "1440", "900");
  await scenario(flags);
  if ((await area("body")).includes("包含的组件")) await button("返回插件");
  else await tab("已安装");
  await until(async () => {
    if ((await area("body")).includes("包含的组件")) return true;
    await button("查看 @mothership/dsh-plugins");
    await sleep(250);
    return false;
  }, "native bundle detail");
}
try {
  await start();
  for (const source of ["card", "detail"])
    for (const code of [401, 403, 404]) {
      await openCatalog();
      if (source === "detail") await browser("set", "viewport", "390", "844");
      await openConfirm(source);
      if (source === "card" && code === 401) {
        const text = await area(".mp-confirm");
        for (const fact of ["当前工作台组织", "企业审核", "weekly-render@2.4.1", "v1.1.0", "不执行安装脚本"])
          assert(text.includes(fact), fact);
        await screenshot("first-install");
      }
      await scenario({ exactStatus: code });
      await button("确认安装");
      if (code === 404) {
        await shows("所选版本已下架或不可用");
        assert((await area()).includes("会议记录"));
        assert(!(await area()).includes("工作周报助手"));
      } else {
        await shows("重新进入工作台");
        const text = await area();
        assert(!text.includes("工作周报助手") && !text.includes("会议记录") && !text.includes("查看详情"));
      }
      assert.equal(await evaluate('document.querySelectorAll(".mp-dialog[open]").length'), 0);
      if (source === "detail" && code !== 403) await screenshot("detail-" + code);
      console.log("PASS", source, "confirmation", code);
    }
  for (const observed of ["running", "restart-required", "disabled"]) {
    await openCatalog({ installed: true, policy: "denied", observed });
    const text = await area(".mp-card");
    assert(text.includes("平台已撤权"));
    assert(text.includes({ running: "运行中", "restart-required": "需要重启", disabled: "已停用" }[observed]));
    if (observed !== "disabled") assert(!text.includes("已停用"));
  }
  for (const unknownVersion of [false, true]) {
    await openCatalog({ installed: true, unknownVersion });
    await openConfirm(unknownVersion ? "detail" : "card", true);
    await shows(unknownVersion ? "旧版本未知" : "v1.0.0 → v1.1.0", ".mp-confirm");
    const text = await area(".mp-confirm");
    for (const fact of ["保留配置及用户数据", "旧版仍获授权且可用", "weekly-render@2.4.1"]) assert(text.includes(fact));
    assert.equal(await evaluate("document.documentElement.scrollWidth"), 390);
    await screenshot(unknownVersion ? "update-unknown" : "update-known");
    await button("取消");
    if (unknownVersion) await button("关闭");
  }
  await browser("set", "viewport", "1440", "900");
  await openLedger({ ledger: 503 });
  await shows("重试", ".mp-installed");
  assert(!(await area(".mp-installed")).includes("账本操作探针"));
  await screenshot("ledger-error");
  await browser("set", "viewport", "390", "844");
  await scenario({ policy: "denied", observed: "restart-required" });
  await button("重试");
  await shows("需要重启", ".mp-installed");
  assert((await area(".mp-installed")).includes("平台已撤权"));
  await screenshot("ledger-retry");
  await openLedger({ ledger: 403 });
  await browser("set", "viewport", "390", "844");
  await shows("重新进入工作台", ".mp-installed");
  assert(!(await area(".mp-installed")).includes("账本操作探针"));
  await openLedger({ ledger: "personal" });
  await until(
    async () =>
      await evaluate(
        'performance.getEntriesByType("resource").filter(e=>e.name.endsWith("/__probe/ledger")).length >= 4',
      ),
    "personal ledger read",
  );
  await until(async () => !(await area(".mp-installed")), "personal bundle omits enterprise contribution");
  await run("docker", ["exec", container, "test", "!", "-e", "/tmp/d1-probe-host-called"]);
  console.log(
    "PASS native ledger error/deny/null/retry, policy observations, install/update decision facts and zero Host dispatches at",
    url,
  );
} finally {
  await close();
}
