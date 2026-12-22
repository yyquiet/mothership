// Run after build:web. Use the actual console and gateway on different sites, with a synthetic DSH.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { createWorkbench } from "../../../server/workbench/gateway.ts";
import { success } from "./api-fixture.ts";

const run = promisify(execFile);
const browser = () => {
  const session = "handoff-" + crypto.randomUUID();
  return async (...args) => (await run("agent-browser", ["--session", session, "--init-script",
    resolve(import.meta.dir, "chinese-browser.js"), ...args], { timeout: 30000 })).stdout.trim();
};
const owner = browser(), other = browser();
const actor = { userId: crypto.randomUUID(), name: "Test", email: "member@example.test", permissions: {}, platformRoles: [] };
const org = { id: crypto.randomUUID(), name: "Team", active: true, permissions: { "workspace.read": "self", "workspace.open": "self" } };
const workspace = { id: crypto.randomUUID(), memberId: crypto.randomUUID(), state: "ready", operation: null, retained: false, expiresAt: null };
const target = { memberId: workspace.memberId, instanceId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 120000), providerId: "test" };
const serve = fetch => Bun.serve({ port: 0, hostname: "127.0.0.1", fetch });
const cluster = serve(request => {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/__mothership/ready")) return new Response(null, { status: 204 });
  if (path.endsWith("/__mothership/session")) return Response.json({ cookie: "dsh-auth-fixture=test" });
  return new Response("DSH owner session");
});
const issuedLink = Promise.withResolvers(), allowSubmit = Promise.withResolvers();
let link, launches = 0;
const server = serve(async request => {
  const path = new URL(request.url).pathname;
  if (path === "/favicon.ico") return new Response(null, { status: 204 });
  if (path === "/health") return Response.json({});
  if (path === "/api/me") return success(actor);
  if (path === "/api/account-sessions") return success([{ ...actor, id: actor.userId }]);
  if (path === "/api/organizations") return success([org]);
  if (path === "/api/console-extensions/catalog") return success([]);
  if (path.endsWith("/sandboxes/mine")) return success(workspace);
  if (path.endsWith("/workbenches")) return success([{ id: workspace.id, source: "cloud", cloud: workspace }]);
  if (path.endsWith("/connect")) {
    const response = await gateway.plugin.handle(new Request(request.url, { method: "POST", headers: { Cookie: "login=fixture" } }));
    const result = await response.json();
    assert.equal(new URL(result.url).hash, "");
    link = result.url + "?lang=zh";
    assert.equal(++launches, 1);
    // Hold the original response until browser B has tried the URL. A cannot have submitted yet.
    issuedLink.resolve(link);
    await allowSubmit.promise;
    return success(result);
  }
  if (path.startsWith("/api/")) return success(null);
  return new Response(Bun.file(resolve("app/web/dist", path === "/workbench" ? "index.html" : path.slice(1))));
});
const probe = serve(() => new Response());
const port = probe.port;
await probe.stop(true);
const gateway = createWorkbench({ platformOrigin: server.url, port, domain: "localhost", secure: false, relaySecret: "fixture",
  identity: { actor: async headers => headers.get("cookie") === "login=fixture" ? actor : null },
  workspaces: { ownedTarget: async (user, orgId, id) =>
    user.userId === actor.userId && orgId === org.id && id === workspace.id ? target : null },
  cluster: { url: cluster.url, key: "fixture" } });
const listener = gateway.start({ hostname: "127.0.0.1", port });
try {
  await owner("open", server.url.origin + "/workbench");
  await owner("wait", "--text", "打开 DSH 工作台");
  await owner("find", "role", "button", "click", "--name", "打开 DSH 工作台", "--exact");
  const pendingLink = await Promise.race([issuedLink.promise, Bun.sleep(10000).then(() => { throw Error("No handoff issued"); })]);
  await other("open", pendingLink);
  await other("wait", "--text", "无法通过此链接登录。请在 Mothership 的「我的工作台」中打开 DSH。");
  await other("open", new URL("/", pendingLink).href);
  await other("wait", "--text", "Return to Mothership");
  allowSubmit.resolve();
  await owner("tab", "t2");
  await owner("wait", "--text", "DSH owner session");
  const root = await owner("get", "url");
  assert.equal(root, new URL("/", link).href);
  await owner("reload");
  await owner("wait", "--text", "DSH owner session");
  await other("open", link);
  await other("wait", "--text", "无法通过此链接登录。请在 Mothership 的「我的工作台」中打开 DSH。");
  await other("set", "viewport", "390", "844");
  // Even a fresh synthetic ticket pasted into a legacy fragment must never be read by the page.
  const issued = await gateway.plugin.handle(new Request(new URL(`/api/organizations/${org.id}/sandboxes/${workspace.id}/connect`, server.url),
    { method: "POST", headers: { Cookie: "login=fixture" } }));
  const fresh = await issued.json();
  await other("open", link.replace("lang=zh", "lang=en") + "#" + fresh.ticket);
  await other("wait", "--text", "You can’t sign in with this link. Open DSH from My workspace in Mothership.");
  await other("open", root);
  await other("wait", "--text", "Return to Mothership");
  assert.equal(launches, 1);
  console.log("PASS browser B denied before redemption, browser A opens with the same single issuance, refresh and replay checks pass");
} catch (error) {
  console.error(await owner("snapshot").catch(() => ""));
  throw error;
} finally {
  allowSubmit.resolve();
  await Promise.all([owner("close"), other("close")].map(result => result.catch(() => {})));
  await Promise.all([listener.stop(), server.stop(true), cluster.stop(true)]);
}
