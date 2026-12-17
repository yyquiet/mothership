// Run against build:web output. All network requests stay inside this fixture.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { failure, success } from "./api-fixture.ts";

const execute = promisify(execFile);
const session = "console-i18n-" + crypto.randomUUID();
const browser = async (...args) => (await execute("agent-browser", ["--session", session, ...args], { timeout: 30000 })).stdout.trim();
const evaluate = async expression => JSON.parse(await browser("--json", "eval", expression)).data.result;
const wait = expression => browser("wait", "--fn", expression);
const see = text => wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
const fits = () => wait("document.documentElement.scrollWidth <= innerWidth");
const actor = { userId: "member", email: "member@example.test", name: "Ada", permissions: {}, platformRoles: [] };
let signedIn = false;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/console-extensions/appearance") return success(null);
  if (pathname === "/api/me") return signedIn ? success(actor) : failure(401, "UNAUTHENTICATED", "请重新登录");
  if (pathname === "/api/account-sessions") return success(signedIn ? [{ ...actor, id: actor.userId }] : []);
  if (pathname === "/api/auth/sign-in/email") {
    const credentials = await request.json();
    assert.equal(credentials.email, actor.email);
    if (credentials.password === "gateway-failure") return new Response("Bad Gateway", { status: 502 });
    if (credentials.password !== "fixture-password") return Response.json({ code: "INVALID_EMAIL_OR_PASSWORD" }, { status: 401 });
    signedIn = true;
    return Response.json({ ok: true });
  }
  if (pathname === "/api/organizations" || pathname === "/api/console-extensions/catalog") return success([]);
  if (pathname === "/health") return Response.json({});
  if (pathname.startsWith("/api/")) return failure(404, "NOT_FOUND", "Unexpected request");
  return new Response(Bun.file(resolve("app/web/dist", pathname.startsWith("/assets/") ? pathname.slice(1) : "index.html")));
} });

async function chooseLanguage(label) {
  await browser("click", ".login-language");
  await browser("wait", ".ant-select-item-option-content");
  await browser("eval", `[...document.querySelectorAll('.ant-select-item-option-content')].find(el => el.textContent === ${JSON.stringify(label)}).click()`);
}
async function switchInHeader(code) {
  await wait('!!document.querySelector(".header-language + .ms-appearance-switcher")');
  const [language, appearance] = await evaluate(`[".header-language", ".ms-appearance-switcher"].map(selector => {
    const { x, y, right } = document.querySelector(selector).getBoundingClientRect();
    return { x, y, right };
  })`);
  assert(language.right <= appearance.x && Math.abs(language.y - appearance.y) < 1);
  await browser("click", ".header-language");
  await menuItem(code);
  await wait(`document.documentElement.lang === ${JSON.stringify(code)}`);
}
async function menuItem(key) {
  const selector = `[data-menu-id$="-${key}"]`;
  await browser("wait", selector);
  await browser("eval", `document.querySelector('${selector}').click()`);
}

try {
  await browser("set", "viewport", "1440", "900");
  await browser("open", server.url.origin);
  await browser("wait", ".login-language");
  await chooseLanguage("简体中文");
  await see("欢迎回来");
  await browser("click", ".login-submit");
  await see("请输入工作邮箱");
  await chooseLanguage("English");
  await see("Enter your work email");
  assert.equal(await evaluate('document.querySelector(".login-story").getAttribute("aria-label")'), "Mothership Enterprise Agent Platform");
  await see("Enter your password");
  assert.equal(await evaluate("document.querySelectorAll('.ant-form-item-explain-error').length"), 2);
  await chooseLanguage("简体中文");
  await see("请输入工作邮箱");
  await browser("fill", "input[type=email]", actor.email);
  await browser("fill", "input[type=password]", "invalid-password");
  await browser("click", ".login-submit");
  await see("邮箱或密码不正确");
  await chooseLanguage("English");
  await see("Incorrect email or password");
  assert.equal(await evaluate("document.documentElement.lang"), "en-US");
  assert.equal(await evaluate("document.querySelector('input[type=email]').value"), actor.email);
  await fits();
  await browser("fill", "input[type=password]", "gateway-failure");
  await browser("click", ".login-submit");
  await see("Request failed (502)");
  await chooseLanguage("简体中文");
  await see("请求失败 (502)");
  assert.equal(await evaluate("document.querySelector('input[type=password]').value"), "gateway-failure");
  await chooseLanguage("English");
  await see("Request failed (502)");
  await browser("fill", "input[type=password]", "fixture-password");
  await browser("click", ".login-submit");
  await see("My workspace");
  await see("No organization yet");
  await browser("set", "media", "dark", "reduced-motion");
  await browser("set", "viewport", "375", "812");
  await browser("wait", "#console-sidebar-expand");
  await fits();
  await wait('!document.querySelector(".ant-message-notice")');
  await switchInHeader("zh-CN");
  await see("暂未加入组织");
  await browser("reload");
  await see("暂未加入组织");
  assert.equal(await evaluate("document.documentElement.lang"), "zh-CN");
  await wait('!document.querySelector(".ant-message-notice")');
  await browser("click", ".account-switcher");
  await browser("wait", '[data-menu-id$="-settings"]');
  assert(await evaluate(`!document.querySelector('[data-menu-id$="-language"]')`));
  await menuItem("settings");
  await menuItem("name");
  await browser("fill", ".ant-drawer input", "In progress");
  await wait("document.querySelector('.ant-drawer-close').getBoundingClientRect().right < innerWidth");
  await browser("click", ".ant-drawer-close");
  await see("放弃本次未保存的修改？");
  await browser("tab", "new", server.url.origin);
  await browser("set", "viewport", "1440", "900");
  await wait('!document.querySelector("#console-sidebar-expand")');
  await see("暂未加入组织");
  await wait('!document.querySelector(".ant-message-notice")');
  await switchInHeader("en-US");
  await see("No organization yet");
  await browser("tab", "close");
  await see("Change name");
  await see("Discard unsaved changes?");
  const dialog = await evaluate("document.querySelector('.ant-modal-confirm').innerText");
  for (const text of ["Closing discards unsaved input.", "Discard changes", "Keep editing"]) assert(dialog.includes(text));
  await wait("!document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)");
  await browser("click", ".ant-modal-confirm-btns .ant-btn-default");
  await wait("!document.querySelector('.ant-modal-confirm')");
  assert.equal(await evaluate("document.querySelector('.ant-drawer input').value"), "In progress");
  await fits();
  console.log("PASS login failure, live translation, workspace, persistence, mobile header and account menu, cross-tab sync, confirmation and drawer draft");
} catch (error) {
  console.error(await evaluate("({lang:document.documentElement.lang, text:document.body.innerText.slice(-600), width:innerWidth})"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
