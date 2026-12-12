import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { workbenchReply } from "./workbench-reply.mjs";

const run = promisify(execFile);
const session = "cloud-dsh-menu-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, ...args], { timeout: 10000 });
const binding = "fixture-binding";
const headers = { "X-Mothership-Resource-Binding": binding };
const oldHash = "f123f1" + "0".repeat(58), nextHash = "f1a3e1" + "0".repeat(58);
const status = { workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(), capability: "supported", dsh: "ready",
  runningSha256: oldHash, selectedSha256: oldHash, recommendedSha256: nextHash, compatible: true, operation: null };
const requests = [];
let oldRestarts = 0;
const entry = await build({
  stdin: { resolveDir: resolve("app"), contents: `
    import { createElement as h } from "react";
    import { createRoot } from "react-dom/client";
    import { AccountMenu } from "../packages/dsh-integration/image/appearance/account-menu.mjs";
    const store = value => ({ getSnapshot: () => value, subscribe: () => () => {} });
    const account = store({ name: "测试成员", organizationName: "测试组织", binding: "${binding}", workbench: { source: "cloud" } });
    createRoot(document.querySelector(".ms-dsh-footer")).render(h(AccountMenu, { wide:true, account, connection:store("connected") }));
  ` },
  bundle: true, write: false, define: { "process.env.NODE_ENV": '"production"' },
  nodePaths: [resolve("app/node_modules")],
});
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/menu.js") return new Response(entry.outputFiles[0].contents, { headers: { "Content-Type": "text/javascript" } });
  if (pathname === "/api/v1/workbench/dsh-update") {
    assert.equal(request.headers.get("X-Mothership-Resource-Binding"), binding);
    if (request.method === "POST") {
      const body = await request.json();
      requests.push(body);
      assert.equal(body.expectedInstanceId, status.instanceId);
      assert.equal(body.expectedRunningSha256, oldHash);
      assert.equal(body.expectedRecommendedSha256, nextHash);
      if (requests.length === 1)
        return workbenchReply({ requestId: crypto.randomUUID(), targetSha256: nextHash }, { status: 202, headers });
      status.operation = { requestId: body.requestId, targetSha256: nextHash, phase: "failed", errorCode: "START_FAILED" };
      status.dsh = "failed";
      return workbenchReply({ requestId: body.requestId, targetSha256: nextHash }, { status: 202, headers });
    }
    return workbenchReply(status, { headers });
  }
  if (pathname === "/api/v1/workbench/restart" && request.method === "POST") {
    assert.equal(request.headers.get("X-Mothership-Resource-Binding"), binding);
    oldRestarts++;
    if (oldRestarts === 1) return new Response(null, { status: 204 });
    return workbenchReply(null, { headers });
  }
  if (pathname === "/") return new Response('<meta charset="utf-8"><title>原生工作台测试</title><div class="ms-dsh-footer"></div><script src="/menu.js"></script>', {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
  return new Response(null, { status: 404 });
} });
const menu = async () => {
  await browser("click", ".ms-dsh-account-trigger");
  await browser("find", "role", "button", "click", "--name", "重启 DSH", "--exact");
};
try {
  await browser("open", server.url.href);
  await menu();
  await browser("wait", "--text", "f123f1 → f1a3e1");
  await browser("find", "role", "button", "click", "--name", "取消", "--exact");
  assert.equal(requests.length, 0);
  await menu();
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--text", "无法确认重启结果");
  assert.equal(requests.length, 1);
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "更新并重启", "--exact");
  await browser("wait", "--text", "请返回 Mothership 的「我的工作台」");
  assert.equal(requests.length, 2);
  status.capability = "legacy";
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "确认重启", "--exact");
  await browser("wait", "--text", "无法确认重启结果");
  assert.equal(oldRestarts, 1);
  await browser("reload");
  await menu();
  await browser("find", "role", "button", "click", "--name", "确认重启", "--exact");
  await browser("wait", "--fn", "!document.querySelector('dialog')");
  assert.equal(oldRestarts, 2);
  assert.equal(requests.length, 2);
  console.log("PASS DSH update receipt matching, failure guidance and bound restart response");
} catch (error) {
  console.error((await browser("snapshot").catch(() => ({ stdout: "" }))).stdout);
  throw error;
} finally {
  await browser("close").catch(() => {});
  await server.stop(true);
}
