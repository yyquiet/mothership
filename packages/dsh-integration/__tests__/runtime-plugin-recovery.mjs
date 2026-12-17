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
  let host = f.reopen();
  const calls = [],
    diagnostics = [];
  let upgrade;
  let installFailure = "restore-failed";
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
        if (input.method === "inventory")
          return Response.json({ ok: true, value: { ok: await host.inventory() } });
        if (input.method === "observations")
          return Response.json({ ok: true, value: { ok: await host.observations() } });
        if (input.method === "install" && input.resourceId === upgrade?.resourceId)
          return Response.json({ ok: true, value: { ok: await host.install(input) } });
        if (["toggle", "install"].includes(input.method)) {
          diagnostics.push(input.operationId);
          const error = input.method === "install" ? installFailure : "receipt-pending";
          return Response.json({
            ok: true,
            value: {
              error,
              ...(input.method === "install" && installFailure !== "outcome-unknown" && { terminal: true }),
            },
          });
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
  const fresh = await installerFixture(await mkdtemp(join(root, "interrupted-")), { packageName: "receipt-example" });
  const install = fresh.publish();
  fresh.beforeExact = () => { throw Object.assign(Error("temporary"), { status: 503 }); };
  await assert.rejects(fresh.service.install(install), { code: "runtime-unavailable" });
  host = fresh.reboot();
  await cli("open", server.url.href + "?view=interrupted#" + fresh.resourceId);
  await cli("wait", "--text", "继续安装");
  await cli("find", "role", "button", "click", "--name", "继续安装", "--exact");
  await cli("wait", "--fn", "Array.from(document.querySelectorAll('article button')).some(b => b.textContent === '完成')");
  await cli("find", "role", "button", "click", "--name", "完成", "--exact");
  await cli("wait", "--text", "已安装");
  assert.deepEqual(calls.slice(1), [[fresh.resourceId, install.operationId]]);
  assert.equal((await fresh.ledger.get(fresh.resourceId)).phase, "done");
  console.log("PASS browser continued original install from its catalog card");

  for (const relink of [false, true]) {
    const fixture = await installerFixture(await mkdtemp(join(root, "upgrade-")), { packageName: "receipt-example" });
    const old = fixture.publish("1.2.0");
    host = fixture.service;
    await host.install(old);
    if (relink) fixture.personal(fixture.source().slice(5), "1.2.0");
    upgrade = { ...fixture.publish("1.2.2"), previous: old.versionId };
    const click = name => cli("find", "role", "button", "click", "--name", name, "--exact");
    await cli("set", "viewport", relink ? "390" : "1280", relink ? "844" : "900");
    await cli("open", server.url.href + "?view=upgrade&relink=" + relink + "#" + encodeURIComponent(JSON.stringify(upgrade)));
    await cli("wait", "--text", "升级到 v1.2.2");
    await cli("screenshot", join(output, relink ? "relink.png" : "upgrade.png"));
    if (relink) {
      await click("查看详情");
      await cli("wait", "--text", "版本详情");
    }
    await cli("eval", "(document.querySelector('.mp-drawer[open]') ?? document).querySelector('.mp-primary').click()");
    await cli("wait", "--text", "v1.2.0 → v1.2.2");
    if (relink) await cli("wait", "--text", "核验旧版归档");
    await cli("screenshot", join(output, relink ? "relink-confirm.png" : "upgrade-confirm.png"));
    await click("确认更新");
    await cli("wait", "--text", "完成");
    await click("完成");
    await cli("wait", "--text", "本地 v1.2.2");
    assert.equal((await host.resolveManaged(fixture.packageName)).versionId, upgrade.versionId);
    console.log("PASS browser enterprise upgrade", relink ? "relinked detail" : "card");
  }
  await cli("set", "viewport", "1280", "900");
  for (const mode of ["history-slow", "history-stale", "history-missing", "history-denied"]) {
    await cli("open", server.url.href + "?view=" + mode);
    await cli("wait", "350");
    const page = (await cli("snapshot")).stdout;
    if (mode === "history-denied") {
      assert.doesNotMatch(page, /验收插件/);
      assert.match(page, /权限|授权|访问/);
    } else {
      assert.match(page, /验收插件/);
      // Only the native inventory establishes presence, even when a prior receipt exists.
      assert.match(page, /未安装/);
      assert.doesNotMatch(page, /有新版本|运行中|最近回报/);
      await cli("find", "role", "button", "click", "--name", "安装", "--exact");
      const dialog = (await cli("snapshot")).stdout;
      assert.match(dialog, /安装到当前工作台/);
      assert.doesNotMatch(dialog, /版本变更|旧版本未知|确认更新/);
      await cli("screenshot", join(output, mode + ".png"));
    }
    console.log("PASS browser", mode, "after the Host read deadline");
  }
  await cli("open", server.url.href + "?view=history-switch");
  await cli("wait", "--text", "验收插件");
  await cli("eval", 'window.dispatchEvent(new CustomEvent("fixture-connection",{detail:false}))');
  assert.doesNotMatch((await cli("snapshot")).stdout, /验收插件|上次操作待核对/);
  await cli("eval", 'window.dispatchEvent(new CustomEvent("fixture-connection",{detail:true}))');
  await cli("wait", "--text", "当前工作台暂无可用企业插件");
  assert.doesNotMatch((await cli("snapshot")).stdout, /验收插件|上次操作待核对/);
  console.log("PASS browser disconnect and replacement discarded late original Host observation");
  for (const [view, button, failure] of [
    ["install", "确认安装", "restore-failed"],
    ["install", "确认安装", "archive-integrity"],
    ["install", "确认安装", "native-failed"],
    ["install", "确认安装", "outcome-unknown"],
    ["toggle", "关闭企业插件", "receipt-pending"],
  ]) {
    installFailure = failure;
    await cli("open", server.url.href + "?view=" + view);
    await cli("find", "role", "button", "click", "--name", button, "--exact");
    const firstId = diagnostics.at(-1);
    assert.match(firstId, /^[a-f0-9-]{36}$/);
    await cli("wait", "--text", "操作编号 " + firstId);
    await cli("screenshot", join(output, view + "-" + failure + "-id.png"));
    await cli("find", "role", "button", "click", "--name", view === "install" ? "重试" : button, "--exact");
    const secondId = diagnostics.at(-1);
    await cli("wait", "--text", "操作编号 " + secondId);
    if (view === "install" && failure !== "outcome-unknown") assert.notEqual(firstId, secondId);
    else assert.equal(firstId, secondId);
    console.log("PASS browser", view, failure, "failed RPC", firstId, "retry", secondId);
  }
}
