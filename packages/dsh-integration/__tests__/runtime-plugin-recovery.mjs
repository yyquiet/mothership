import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { installerFixture } from "./installer-fixture.mjs";

const [output] = process.argv.slice(2);
if (!output) throw Error("Supply a screenshot directory");
await mkdir(output, { recursive: true });
const compiled = await build({
  entryPoints: [join(import.meta.dir, "recovery-browser-client.mjs")],
  nodePaths: [join(import.meta.dir, "../../../app/node_modules")],
  bundle: true,
  format: "esm",
  write: false,
});
const exec = promisify(execFile);
for (const allowOld of [true, false]) {
  const root = await mkdtemp(join(tmpdir(), "plugin-browser-")),
    session = "recovery-" + crypto.randomUUID();
  const cli = (...args) =>
    exec(process.env.AGENT_BROWSER_BIN ?? "agent-browser", ["--session", session, ...args], { timeout: 30000 });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const f = await installerFixture(root);
  const old = f.publish(),
    candidate = f.publish("2.0.0");
  await f.service.install(old);
  f.lostRemove = true;
  await assert.rejects(f.service.install(candidate), /outcome-unknown/);
  assert.equal(f.source(), undefined);
  f.withdrawn = new Set([candidate.versionId, ...(allowOld ? [] : [old.versionId])]);
  const host = f.reopen(),
    calls = [],
    diagnostics = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/")
        return new Response('<main></main><script type="module" src="/app.js"></script>', {
          headers: { "content-type": "text/html" },
        });
      if (path === "/app.js")
        return new Response(compiled.outputFiles[0].contents, { headers: { "content-type": "text/javascript" } });
      if (path !== "/rpc" || req.method !== "POST") return new Response(null, { status: 404 });
      const input = await req.json();
      try {
        if (input.method === "observations")
          return Response.json({ ok: true, value: { ok: await host.observations() } });
        if (["toggle", "install"].includes(input.method)) {
          diagnostics.push(input.operationId);
          const error = input.method === "install" ? "restore-failed" : "receipt-pending";
          return Response.json({ ok: true, value: { error } });
        }
        if (input.method !== "resume") throw Error("unexpected-method");
        calls.push([input.resourceId, input.operationId]);
        return Response.json({ ok: true, value: { ok: await host.resume(input) } });
      } catch (error) {
        return Response.json({ ok: true, value: { error: error.code ?? "unexpected-method" } });
      }
    },
  });
  cleanup.defer(() => server.stop(true));
  cleanup.defer(() => cli("close").catch(() => {}));
  await cli("open", server.url.href);
  await cli("wait", "--text", "上次操作待核对");
  await cli("find", "role", "button", "click", "--name", "核对上次操作", "--exact");
  await cli("wait", "--text", allowOld ? "已恢复旧版本" : "旧版本也未恢复");
  await cli("screenshot", join(output, allowOld ? "resume-old.png" : "resume-denied.png"));
  assert.deepEqual(calls, [[candidate.resourceId, candidate.operationId]]);
  const saved = await f.ledger.get(f.resourceId);
  assert.equal(saved.phase, allowOld ? "restored" : "failed");
  assert.equal(!!f.source(), allowOld);
  console.log("PASS browser member recovery", saved.phase, "original operation", candidate.operationId);
  if (!allowOld) continue;
  for (const [view, button] of [
    ["install", "确认安装"],
    ["toggle", "关闭企业插件"],
  ]) {
    await cli("open", server.url.href + "?view=" + view);
    await cli("find", "role", "button", "click", "--name", button, "--exact");
    const firstId = diagnostics.at(-1);
    assert.match(firstId, /^[a-f0-9-]{36}$/);
    await cli("wait", "--text", "操作编号 " + firstId);
    await cli("screenshot", join(output, view + "-failure-id.png"));
    await cli("find", "role", "button", "click", "--name", view === "install" ? "重试" : button, "--exact");
    const secondId = diagnostics.at(-1);
    await cli("wait", "--text", "操作编号 " + secondId);
    if (view === "install") assert.notEqual(firstId, secondId);
    else assert.equal(firstId, secondId);
    console.log("PASS browser", view, "failed RPC", firstId, "retry", secondId);
  }
}
