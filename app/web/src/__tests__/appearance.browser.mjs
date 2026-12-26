import { forestForBrand } from "@mothership/ui/theme";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { success, failure } from "./api-fixture.ts";

import { illustrated, standard } from "./theme-fixture.ts";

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
let brand = enterprise, actor, selectedKey = null, reads = 0, writes = 0, unavailable = false;
let blockedTheme;
const accountPosts = [];
const transfers = [];
let revision = 1;
const { assets, targets, ...publicTheme } = illustrated;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/api/console-extensions/appearance") return success(brand);
  if (blockedTheme && !blockedTheme.pending && request.method === "GET" && path === blockedTheme.path) {
    // Hold only the old account's read. The new account must apply its own first response unaided.
    blockedTheme.pending = true;
    blockedTheme.started.resolve(request.headers);
    await blockedTheme.release.promise;
  }
  if (path === "/api/console-extensions/theme/login") return success(publicTheme);
  if (path === "/api/console-extensions/theme" && actor) {
    if (request.method === "PUT") {
      writes++;
      selectedKey = (await request.json()).key;
      return success({ success: true });
    }
    reads++;
    if (unavailable) return success({ selectedKey: null, preferenceUnavailable: !!selectedKey, choices: [], theme: standard });
    const first = actor === users[0];
    const selected = first ? selectedKey : null;
    const digest = selected === "illustrated" ? String(revision).repeat(64) : undefined;
    const known = new URL(request.url).searchParams.get("digest");
    const unchanged = !!digest && known === digest;
    const theme = selected === null ? standard : selected === "builtin:forest" || unchanged ? null : illustrated;
    const response = success({ choices: first ? [{ key: "illustrated", name: "深绿（系统内置）" }, { key: "builtin:forest", name: "Forest" }] : [],
      selectedKey: selected, defaultKey: "standard", digest, theme, ...(unchanged && { unchanged }) });
    transfers.push({ account: request.headers.get("X-Mothership-Account"), known, unchanged, bytes: (await response.clone().arrayBuffer()).byteLength });
    return response;
  }
  if (path === "/api/me") return actor ? success(actor) : failure(401, "UNAUTHENTICATED", "Sign in required");
  if (path === "/api/invitations/preview") return success({ email: "member@example.test", organization: null, hasAccount: false });
  if (path === "/api/console-extensions/catalog") return success([]);
  if (path === "/api/account-sessions") return success(actor || blockedTheme ? users : []);
  if (request.method === "POST" && (path === "/api/auth/sign-in/email" || path.endsWith("/activate"))) {
    blockedTheme?.post.resolve();
    accountPosts.push(path);
    if (!actor) return failure(401, "UNAUTHENTICATED", "Sign in required");
  }
  if (path.endsWith("/activate")) {
    actor = users.find(user => path.includes(user.id));
    return success(null);
  }
  if (path === "/api/organizations") return success([]);
  if (path.startsWith("/api/")) return success(null);
  const file = Bun.file(resolve("app/web/dist", ["/", "/workbench", "/invite"].includes(path) ? "index.html" : path.slice(1)));
  return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
} });

async function withSlowTheme(path, runAction) {
  blockedTheme = { path, started: Promise.withResolvers(), release: Promise.withResolvers(), post: Promise.withResolvers() };
  try {
    const withinLimit = (promise, reason) => Promise.race([promise, Bun.sleep(5000).then(() => assert.fail(reason))]);
    await runAction(() => withinLimit(blockedTheme.started.promise, "Expected a theme request"),
      () => withinLimit(blockedTheme.post.promise, "Theme read blocked the account change"));
  } finally {
    blockedTheme.release.resolve();
    blockedTheme = undefined;
  }
}

try {
  await browser("set", "media", "light", "reduced-motion");
  await browser("open", server.url.origin);
  await browser("wait", "--text", enterprise.loginCopy);
  const waitBrand = value => browser("wait", "--fn", `getComputedStyle(document.documentElement).getPropertyValue("--ms-brand").trim() === "${value}"`);
  const waitTheme = async theme => {
    await waitBrand(theme.dark.brand);
    await browser("wait", "--fn", `getComputedStyle(document.documentElement).getPropertyValue("--ms-spacing").trim() === "${theme.metrics.spacing}px"`);
  };
  await waitBrand(illustrated.light.brand);
  const color = () => evaluate('getComputedStyle(document.documentElement).getPropertyValue("--ms-brand").trim()');
  assert.equal(await color(), illustrated.light.brand);
  assert.equal(await evaluate("document.title"), enterprise.title);
  assert.equal(await evaluate('document.querySelector(".login-background").src'), logo);
  assert.equal(await evaluate('document.querySelector(".login-story h1").textContent'), enterprise.loginHeading);
  // Hold response headers back. A public read must neither renew the session nor queue account changes behind it.
  await evaluate('document.cookie = "appearanceFixture=present; path=/"');
  for (const login of [true, false]) {
    await withSlowTheme("/api/console-extensions/theme/login", async (started, posted) => {
      await browser("reload");
      await browser("wait", ".login-submit");
      const headers = await started();
      assert.equal(headers.get("cookie"), null);
      assert.equal(headers.get("X-Mothership-Session-Refresh"), null);
      accountPosts.length = 0;
      if (login) {
        await browser("fill", "input[type=email]", users[0].email);
        await browser("fill", "input[type=password]", "fixture-only");
        await browser("click", ".login-submit");
        await posted();
        await browser("wait", ".login-error");
      } else {
        await browser("click", `button[title="${users[0].email}"]`);
        await posted();
        await browser("wait", ".login-account-options .ant-alert");
      }
      assert.deepEqual(accountPosts, [login ? "/api/auth/sign-in/email" : `/api/account-sessions/${users[0].id}/activate`]);
    });
  }
  await browser("reload");
  await waitBrand(illustrated.light.brand);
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
  await withSlowTheme("/api/console-extensions/theme/login", async started => {
    await browser("open", server.url.origin + "/invite#example");
    const headers = await started();
    assert.equal(headers.get("cookie"), null);
    assert.equal(headers.get("X-Mothership-Session-Refresh"), null);
    await browser("wait", "--text", "创建 " + enterprise.name + " 账号");
  });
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
  await waitTheme(standard);
  assert.equal(await color(), standard.dark.brand);
  await browser("click", ".ms-appearance-switcher");
  const menuItem = key => `.ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) [data-menu-id$="theme:${key}"]`;
  const builtinForest = menuItem("builtin:forest");
  await browser("wait", builtinForest);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(builtinForest)}).textContent`), "深绿（系统内置）");
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(menuItem("illustrated"))}).textContent`), "深绿（系统内置） · illustrated");
  const beforeSelection = reads;
  await browser("click", builtinForest);
  const builtin = forestForBrand(enterprise);
  await waitTheme(builtin);
  assert.equal(selectedKey, "builtin:forest");
  assert.equal(reads, beforeSelection + 1);
  assert.equal(writes, 1);
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", menuItem(""));
  await browser("click", menuItem(""));
  await waitTheme(standard);
  assert.equal(selectedKey, null);
  await browser("click", ".ms-appearance-switcher");
  const illustratedChoice = '.ant-dropdown:not(.ant-dropdown-hidden):not(.ant-slide-up):not(.ant-slide-down) [data-menu-id$="theme:illustrated"]';
  await browser("wait", illustratedChoice);
  await browser("click", illustratedChoice);
  await waitTheme(illustrated);
  const firstRead = transfers.at(-1);
  assert.equal(firstRead.unchanged, false);
  const focus = async () => {
    const count = transfers.length;
    await evaluate('window.dispatchEvent(new Event("focus"))');
    for (let i = 0; transfers.length === count && i < 40; i++) await Bun.sleep(50);
    assert.equal(transfers.length, count + 1);
    await waitTheme(illustrated);
    return transfers.at(-1);
  };
  const resumed = [];
  for (let i = 0; i < 3; i++) {
    const read = await focus();
    assert(read.unchanged && read.bytes < firstRead.bytes);
    resumed.push(read.bytes);
  }
  revision++;
  assert.equal((await focus()).unchanged, false, "same key new version needs a full response");
  revision--;
  assert.equal((await focus()).unchanged, false, "rollback needs the prior images");
  console.log("Member theme, response bytes including envelope", { first: firstRead.bytes, resumed });
  assert(await evaluate('!!document.querySelector(".ms-appearance-switcher .anticon")'));
  assert.equal(await evaluate('document.querySelector(".sidebar-brand .ms-brand-image")?.src'), logo);
  assert.equal(writes, 3);
  assert.equal(await evaluate("location.pathname"), "/workbench");
  await browser("click", ".account-switcher");
  const account = `.ant-dropdown:not(.ant-slide-up):not(.ant-slide-down) [data-menu-id$="account:${users[1].id}"]`;
  await browser("wait", account);
  await withSlowTheme("/api/console-extensions/theme", async (started, posted) => {
    await evaluate('window.dispatchEvent(new Event("mothership:appearance-change"))');
    const headers = await started();
    assert.equal(headers.get("X-Mothership-Account"), users[0].userId);
    assert.equal(headers.get("X-Mothership-Session-Refresh"), "1");
    await browser("click", account);
    await posted();
    await browser("wait", "--fn", 'document.title === "协作中心(成员乙)"');
    await waitTheme(standard);
  });
  await waitTheme(standard);
  assert.equal(writes, 3);
  assert(transfers.some(read => read.account === users[1].userId && read.known === null), "new account cannot send another account's digest");
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu");
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(builtinForest)})`), false);
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", "--fn", '!document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu")');
  unavailable = true;
  await browser("reload");
  await waitTheme(standard);
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", menuItem(""));
  assert(await evaluate('document.body.innerText.includes("个人主题暂不可用")'));
  await browser("click", menuItem(""));
  await browser("wait", "--fn", '!document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu")');
  await browser("click", ".ms-appearance-switcher");
  await browser("wait", ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu");
  await browser("wait", "--fn", '!document.body.innerText.includes("跟随平台默认")');
  assert.equal(selectedKey, null);
  assert.equal(writes, 4);
  await browser("click", ".ms-appearance-switcher");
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
