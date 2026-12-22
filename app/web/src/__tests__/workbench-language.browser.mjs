// Run against build:web. Hold each launch open until a real console language selection is made.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { success } from "./api-fixture.ts";

const run = promisify(execFile);
const session = "workbench-language-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", resolve(import.meta.dir, "chinese-browser.js"), ...args], { timeout: 30000 });
const actor = { userId: "user", name: "Ada", email: "ada@example.test", permissions: {}, platformRoles: [] };
const permissions = { "workspace.read": "self", "workspace.start": "self", "workspace.open": "self", "workbench.manage": "self" };
const cloud = { id: "cloud", memberId: actor.userId, state: "stopped", operation: null, retained: false, expiresAt: null };
const local = { id: "local", source: "local", name: "Mac", targetOS: "macos", bindingGeneration: 1,
  connectionState: "online", dshState: "ready", allowedActions: ["open"] };
const starting = Promise.withResolvers(), connecting = Promise.withResolvers();
let waiting;
const sync = await Bun.build({ entrypoints: ["packages/dsh-integration/image/workbench/language.mjs"], target: "browser" });
assert(sync.success, sync.logs.join("\n"));
const workspace = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (new URL(request.url).pathname === "/sync.js") return new Response(sync.outputs[0]);
  if (new URL(request.url).pathname !== "/_handoff") return new Response(null, { status: 404 });
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("origin"), server.url.origin);
  assert.equal(await request.text(), "ticket=" + "a".repeat(32));
  // A passive hello must preserve the saved DSH-only language. Only a change can replace it.
  return new Response(`<!doctype html><body><script type="module">
    import { syncWorkbenchLanguage } from "/sync.js";
    const host = { status: "ready", value: { preference: "fr" } };
    const form = { getSnapshot: () => host, subscribe: () => () => {} };
    const snapshot = { active: "fr" };
    const locale = { getSnapshot: () => snapshot, subscribe: () => () => {},
      setLocale(id) { snapshot.active = id; document.body.textContent = "selected " + id; } };
    syncWorkbenchLanguage({ locale, configForms: { get: () => form } }, ${JSON.stringify(server.url.origin)});
  </script>`, { headers: { "Content-Type": "text/html" } });
} });
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return Response.json({});
  if (pathname === "/favicon.ico") return new Response(null, { status: 204 });
  if (pathname === "/api/me") return success(actor);
  if (pathname === "/api/account-sessions") return success([{ ...actor, id: actor.userId }]);
  if (pathname === "/api/organizations") return success([{ id: "org", name: "Team", active: true, permissions }]);
  if (pathname === "/api/console-extensions/catalog") return success([]);
  if (pathname.endsWith("/sandboxes/mine")) return success(cloud);
  if (pathname.endsWith("/workbenches")) return success([{ id: cloud.id, source: "cloud", cloud }, local]);
  if (pathname.endsWith("/cloud/start")) {
    waiting = starting;
    await starting.promise;
    cloud.state = "ready";
    return success(cloud);
  }
  if (pathname.endsWith("/connect")) {
    if (pathname.endsWith("/local/connect")) {
      waiting = connecting;
      await connecting.promise;
    }
    return success({ url: workspace.url.origin + "/_handoff", ticket: "a".repeat(32) });
  }
  if (pathname.startsWith("/api/")) return success(null);
  return new Response(Bun.file(resolve("app/web/dist", pathname === "/workbench" ? "index.html" : pathname.slice(1))));
} });

try {
  await browser("open", server.url.origin + "/workbench");
  await browser("wait", "--text", "Mac");
  for (const [card, gate, code, tab] of [
    ["云端工作台", starting, "en-US", "t2"], ["Mac", connecting, "zh-CN", "t3"],
  ]) {
    await browser("click", `[aria-label="${card}"] .workbench-card-actions button.ant-btn-primary`);
    await browser("tab", "t1");
    await browser("click", ".header-language");
    const option = `[data-menu-id$="-${code}"]`;
    await browser("wait", option);
    assert.equal(waiting, gate, `${card} should be awaiting its launch response`);
    await browser("eval", `document.querySelector('${option}').click()`);
    await browser("wait", "--fn", `document.documentElement.lang === "${code}"`);
    gate.resolve();
    await browser("tab", tab);
    await browser("wait", "--text", "selected " + code.slice(0, 2));
    await browser("tab", "t1");
  }
  console.log("PASS language selections during cloud startup and local connection reach the new workbench");
} finally {
  starting.resolve();
  connecting.resolve();
  await browser("close").catch(() => {});
  server.stop(true);
  workspace.stop(true);
}
