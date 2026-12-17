import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { success, failure } from "./api-fixture.ts";

const run = promisify(execFile);
const session = "ms-appearance-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
const evaluate = async code => JSON.parse((await browser("--json", "eval", code)).stdout).data.result;
const viewport = width => browser("set", "viewport", String(width), "844");
const fits = async () => assert(await evaluate("document.documentElement.scrollWidth <= innerWidth"), "page overflows viewport");
const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const enterprise = { name: "EnterprisePlatform".repeat(3), title: "协作中心", preset: "ocean",
  loginHeading: "欢迎登录企业工作台", loginCopy: "请使用团队邮箱登录。", logo, loginBackground: logo };
const users = ["成员甲", "成员乙"].map((name, i) => ({
  id: crypto.randomUUID(), userId: crypto.randomUUID(), name, email: i + "@example.test", permissions: {}, platformRoles: [],
}));
let brand = enterprise, actor;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/api/console-extensions/appearance") return success(brand);
  if (path === "/api/me") return actor ? success(actor) : failure(401, "UNAUTHENTICATED", "Sign in required");
  if (path === "/api/invitations/preview") return success({ email: "member@example.test", organization: null, hasAccount: false });
  if (path === "/api/console-extensions/catalog") return success([]);
  if (path === "/api/account-sessions") return success(actor ? users : []);
  if (path.endsWith("/activate")) {
    actor = users.find(user => path.includes(user.id));
    return success(null);
  }
  if (path === "/api/organizations") return success([]);
  if (path.startsWith("/api/")) return success(null);
  const file = Bun.file(resolve("app/web/dist", ["/", "/workbench", "/invite"].includes(path) ? "index.html" : path.slice(1)));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
} });

try {
  await browser("set", "media", "light", "reduced-motion");
  await browser("open", server.url.origin);
  await browser("wait", "--text", enterprise.loginCopy);
  assert.equal(await evaluate("document.title"), enterprise.title);
  assert.equal(await evaluate('document.querySelector(".login-background").src'), logo);
  assert.equal(await evaluate('document.querySelector(".login-story h1").textContent'), enterprise.loginHeading);
  for (const width of [1440, 1280, 768, 390, 320]) {
    await viewport(width);
    await fits();
  }
  await browser("fill", "input[type=email]", "unsaved@example.test");
  brand = { name: "无效品牌", logo: "https://invalid.test" };
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await browser("wait", "--text", "登录 Mothership");
  assert.equal(await evaluate('document.querySelector("input[type=email]").value'), "unsaved@example.test");
  assert((await evaluate('document.querySelector(\'link[rel="icon"]\').href')).startsWith("data:image/svg+xml,"), "icon fallback");
  brand = enterprise;
  await browser("open", server.url.origin + "/invite#example");
  await browser("wait", "--text", "创建 " + enterprise.name + " 账号");
  await fits();
  actor = users[0];
  await viewport(1440);
  await browser("open", server.url.origin + "/workbench");
  await browser("wait", ".account-switcher");
  assert.equal(await evaluate("document.title"), enterprise.title + "(" + actor.name + ")");
  assert.equal(await evaluate('document.querySelector(".sidebar-brand .ms-brand-name").textContent'), enterprise.name);
  assert(await evaluate('document.querySelector(".sidebar-collapse").getBoundingClientRect().right <= 240'), "desktop toggle remains visible");
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", ".ant-dropdown:not(.ant-slide-up):not(.ant-slide-down) .ant-dropdown-menu");
  await browser("click", '[data-menu-id$="-dark"]');
  await browser("wait", "html[data-ms-theme=dark]");
  await browser("click", ".account-switcher");
  const account = `.ant-dropdown:not(.ant-slide-up):not(.ant-slide-down) [data-menu-id$="account:${users[1].id}"]`;
  await browser("wait", account);
  await browser("click", account);
  await browser("wait", "--fn", 'document.title === "协作中心(成员乙)"');
  await viewport(320);
  await browser("wait", "--fn", 'window.matchMedia("(max-width: 1000px)").matches && !!document.querySelector("#console-sidebar-expand")');
  await browser("click", "#console-sidebar-expand");
  await browser("wait", ".mobile-navigation .ms-brand-name");
  await fits();
  assert(await evaluate('document.querySelector(".mobile-navigation .ms-brand-name").getBoundingClientRect().right <= 268'), "mobile brand remains visible");
  await browser("wait", ".mobile-navigation .ant-drawer-content-wrapper:not([class*=motion]):not([class*=enter]) .ant-drawer-close");
  await browser("click", ".mobile-navigation .ant-drawer-close");
  await browser("wait", "--fn", '!document.querySelector(".mobile-navigation .ant-drawer-mask")');
  await browser("click", ".account-switcher");
  await browser("wait", "--text", "退出当前账号");
  await browser("eval", 'document.querySelector(`[data-menu-id$="-current-out"]`).click()');
  await browser("wait", ".ant-modal-confirm");
  brand = null;
  await evaluate('window.dispatchEvent(new Event("mothership:appearance-change"))');
  await browser("wait", "--fn", 'document.title === "Mothership(成员乙)"');
  assert(await evaluate('!!document.querySelector("html[data-ms-theme=dark] .ant-modal-confirm")'), "theme and modal retained");
  await fits();
  console.log("PASS login, invite, account switch, mobile drawer, modal, dark preference and live brand fallback");
} catch (error) {
  console.error(await evaluate(`({ title: document.title, width: innerWidth, scroll: document.documentElement.scrollWidth,
    brand: document.querySelector(".ms-brand-name")?.getBoundingClientRect(), text: document.body.innerText.slice(0, 280) })`));
  await browser("screenshot", resolve("app/web/dist/brand-failure.png"));
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.stop(true);
}
