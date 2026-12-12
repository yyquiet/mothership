import { nativeCompositionProbe } from "./native-composition-probe.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { marketFixture } from "./plugin-market-fixture.mjs";

const fixtureBundle = process.argv.includes("--browser");
const browser = fixtureBundle || process.argv.includes("--managed-browser");
const authorProjects = process.argv.includes("--author-projects");
assert(!authorProjects || process.env.MOTHERSHIP_TEST_DISPOSABLE === "1", "Author probe requires a disposable test container");
assert.equal(execFileSync("dsh", ["--version"], { encoding: "utf8" }).trim(), "0.2.2-rc.5");
assert.equal(execFileSync("pnpm", ["--version"], { encoding: "utf8" }).trim(), "11.28.5");
const home = authorProjects ? "/data/home" : await mkdtemp(join(tmpdir(), "native-market-"));
const key = randomBytes(32).toString("base64url");
const token = randomUUID(),
  name = "@mothership/dsh-plugins";
const address = Object.values(networkInterfaces())
  .flat()
  .find((item) => item?.family === "IPv4" && !item.internal)?.address;
assert(address);
const receiptRetry = process.argv.includes("--receipt-retry");
const scope = { workspaceId: randomUUID(), instanceId: token };
const retryTarget = { resourceId: randomUUID(), versionId: randomUUID(), sha256: "a".repeat(64) };
let downloads = 0, compositionBytes, compositionClientObserved = false;
const compositionUpload = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const success = data => JSON.stringify({ data, requestId: randomUUID() });
const origin = createServer(async (req, res) => {
  if (authorProjects && req.method === "PUT" && req.url === "/api/v1/runtime/plugins/uploads/" + compositionUpload.id && req.headers.authorization === "PluginUpload " + compositionUpload.token) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 104857600) return res.writeHead(413).end(); chunks.push(chunk); }
    compositionBytes = Buffer.concat(chunks);
    return res.writeHead(200, { "content-type": "application/json" }).end(success({ id: compositionUpload.id }));
  }
  if (req.headers.authorization !== "Bearer " + token) return res.writeHead(403).end();
  res.setHeader("content-type", "application/json");
  if (authorProjects && req.url === "/api/v1/runtime/plugins/limits")
    return res.end(success({ compressedBytes: 104857600, unpackedBytes: 268435456, fileBytes: 52428800, files: 5000 }));
  if (receiptRetry) {
    const path = "/api/v1/runtime/plugins",
      exact = path + "/catalog/" + retryTarget.resourceId + "/versions/" + retryTarget.versionId;
    if (req.url === path + "/context") return res.end(success(scope));
    if (req.url === exact)
      return res.end(
        success({
          ...retryTarget,
          current: true,
          definition: { packageName: "receipt-test", packageVersion: "1.0.0", sha256: retryTarget.sha256, size: 8 },
        }),
      );
    if (req.url === exact + "/download") {
      downloads++;
      return res.end("short");
    }
    if (req.url === path + "/receipts") {
      const bytes = [];
      for await (const chunk of req) bytes.push(chunk);
      return res.end(
        success({
          ...JSON.parse(Buffer.concat(bytes)),
          workspaceId: scope.workspaceId,
          source: "workspace-report",
        }),
      );
    }
  }
  if (req.url !== "/api/v1/runtime/manifest") return res.writeHead(403).end();
  res.end(
    success({ format: 1, defaultModel: null, models: [], skills: [], directSkillIds: [], mcp: [], agents: [] }),
  );
});
await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
const relay = spawn("node", ["/opt/mothership/relay.mjs"], {
  env: {
    PATH: process.env.PATH,
    HOME: home,
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, "agents"),
    MOTHERSHIP_RELAY_KEY: key,
    ...(!fixtureBundle && {
      MOTHERSHIP_RESOURCE_ORIGIN: "http://127.0.0.1:" + origin.address().port,
      MOTHERSHIP_RESOURCE_TOKEN: token,
    }),
  },
  stdio: "ignore",
});
let cookie, proxy;
const local = (path, options = {}) =>
  fetch("http://" + address + ":3080" + path, {
    ...options,
    headers: {
      "x-mothership-relay-key": key,
      ...(cookie && { "x-mothership-dsh-cookie": cookie }),
      ...options.headers,
    },
    signal: AbortSignal.timeout(30_000),
  });
async function rpc(method, args) {
  const rpcId = randomUUID();
  const res = await local("/api/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args } }),
  });
  const msg = await res.json();
  assert.equal(msg.rpcId, rpcId);
  assert(msg.result.ok, method);
  return msg.result.value;
}
async function graph() {
  const page = await local("/");
  const html = await page.text();
  assert(!html.includes(key) && !html.includes(token));
  const code = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
    .map((x) => x[1])
    .find((s) => /^\s*globalThis\["__DSH_BOOT__"\]/.test(s));
  assert(code);
  const globals = {};
  runInNewContext(code, { globalThis: globals }, { timeout: 500 });
  return globals.__DSH_BOOT__.entries;
}
async function until(check, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error("Timed out waiting for native probe condition");
}
try {
  await until(async () => (await local("/__mothership/ready").catch(() => null))?.status === 204);
  cookie = (await (await local("/__mothership/session", { method: "POST" })).json()).cookie;
  if (fixtureBundle) {
    // The disposable package adds a real bundle layer so we can exercise native hot removal.
    // The entry under /fixture is built from the same views with an explicit, controlled operations adapter.
    const pkg = join(home, "package");
    await mkdir(pkg);
    await cp("/fixture", pkg, { recursive: true });
    const manifest = JSON.parse(await readFile(join(pkg, "package.json"), "utf8"));
    manifest.dsh.bundle = { patch: "./cordis.patch.yml" };
    await writeFile(join(pkg, "cordis.patch.yml"), JSON.stringify([{ insert: [{ id: "d1-probe-market", name }] }]));
    await writeFile(join(pkg, "package.json"), JSON.stringify(manifest));
    const archive = join(home, "market.tgz");
    execFileSync("tar", ["-czf", archive, "-C", home, "package"]);
    assert.equal(
      (await rpc("pluginManager/installBundle", { spec: archive, options: { expected: { name, version: "1.0.0" } } }))
        .application,
      "applied",
    );
  }
  const entries = await graph();
  assert(entries.some((e) => e.id === "@deepseek-ai/dsh-client-ui-plugin-manager"));
  const entry = entries.find((e) => e.id === name);
  assert(entry);
  const res = await local("/" + entry.url.replace(/^\//, ""));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /window\.__ModuleLoader__\.load/);
  console.log("PASS native Plugin Manager and market Client in the fixed DSH boot graph.");
  if (authorProjects) {
    for (const area of ["home", "workspace"]) {
      const project = join("/data", area, "测试", "author-" + area);
      const name = "@local/author-" + area;
      const manifest = { name, version: "1.0.0", type: "module", main: "host.mjs", engines: { dsh: "0.2.2-rc.5" },
        exports: { ".": "./host.mjs", "./locale/*.json": "./locale/*.json" },
        files: ["host.mjs", "patch.json", "locale"], dsh: { bundle: { patch: "./patch.json" } } };
      await mkdir(project, { recursive: true });
      await mkdir(join(project, "locale"));
      await writeFile(join(project, "locale/en.json"), JSON.stringify({ meta: { title: "Author probe" } }));
      await writeFile(join(project, "locale/zh.json"), JSON.stringify({ meta: { title: "投稿探针" } }));
      await writeFile(join(project, "package.json"), JSON.stringify(manifest));
      await writeFile(join(project, "host.mjs"), "export function apply() {}");
      await writeFile(join(project, "patch.json"), JSON.stringify([{ insert: [{ id: "author-" + area, name }] }]));
      const install = await rpc("pluginManager/installBundle", { spec: project, options: { expected: { name, version: "1.0.0" } } });
      assert.equal(install.application, "applied", "Native author fixture install: " + JSON.stringify(install));
      const author = (method, args = {}) => rpc("mothershipPluginAuthor/invoke", { input: { requestId: randomUUID(), method, ...args } });
      const id = "installed/" + name;
      assert.deepEqual((await author("projects")).ok.find(p => p.id === id)?.displayTitle, { en: "Author probe", zh: "投稿探针" });
      await rpc("pluginManager/setBundleEnabled", { name, enabled: false });
      assert((await author("projects")).ok.some(p => p.id === id), "disabled plugins remain available for submission");
      const root = (await author("directories", { directoryId: area })).ok;
      assert(!(await author("find-projects", { directoryId: area })).ok.projects.some(p => p.id === id), "discovery must not recurse into nested projects");
      const testFolder = root.entries.find(row => row.name === "测试");
      assert(testFolder, "workbench picker can enter the test directory");
      const found = (await author("find-projects", { directoryId: testFolder.id })).ok;
      assert(found.projects.some(row => row.id === id), "directory and installed aliases must identify the same project");
      const metadata = (await author("provenance", { sources: [{ projectId: id, packageName: name }] })).ok;
      assert.equal(metadata[0].git, "not-installed", "default image does not install Git");
      assert.equal(metadata[0].packageName, name);
      assert(!JSON.stringify(metadata).includes("/data/"), "private source snapshot must not retain absolute workbench paths");
      const preview = await author("preview", { projectId: id });
      assert(preview.ok, "Native local project rejected: " + preview.error);
      assert.equal(preview.ok.packageName, name);
      assert.deepEqual(preview.ok.files.map(f => f.path), ["host.mjs", "locale/en.json", "locale/zh.json", "package.json", "patch.json"]);
      assert.equal(preview.ok.name, "Author probe");
      delete manifest.engines;
      await writeFile(join(project, "package.json"), JSON.stringify(manifest));
      assert.equal((await author("preview", { projectId: id })).ok?.dshRange, "0.2.2-rc.5");
      assert.equal(JSON.parse(await readFile(join(project, "package.json"), "utf8")).engines, undefined);
      // Keep the installed fixture runnable when the next native install reconciles existing bundles.
      await writeFile(join(project, "host.mjs"), "export function apply() {}\nexport const load = name =>\nimport(name);");
      const rejection = await author("preview", { projectId: id });
      assert.equal(rejection.error, "open-dependency");
      assert.deepEqual(rejection.diagnostic, { rule: "dynamic-module-request", file: "host.mjs", line: 3, column: 1 });
      console.log("PASS native local developer bundle in " + area + ": installed -> selected -> exact file preview; default current DSH compatibility preserves source.");
      console.log("PASS native Author Remote preserves refusal and the exact safe module diagnostic.");
    }
  }
  if (authorProjects) await nativeCompositionProbe({ author: (method, input) => rpc("mothershipPluginAuthor/invoke", { input: { ...input, method, requestId: randomUUID() } }), rpc, graph, home, upload: compositionUpload, uploaded: () => compositionBytes });
  if (receiptRetry) {
    const method = "mothershipPluginInstall/invoke",
      operationId = randomUUID();
    for (const id of [operationId, operationId, randomUUID()]) {
      const reply = await rpc(method, { input: { method: "install", ...retryTarget, operationId: id } });
      assert.deepEqual(reply, { error: "archive-integrity", terminal: true });
      const status = await rpc(method, {
        input: { method: "status", resourceId: retryTarget.resourceId, operationId: id },
      });
      assert.equal(status.ok.phase, "failed");
      assert.equal(status.ok.operationId, id);
    }
    assert.equal(downloads, 2);
    console.log("PASS native Typert terminal reply, original failure replay, two distinct download attempts.");
  }
  if (browser) {
    proxy = createServer(async (req, res) => {
      if (authorProjects && req.url === "/__probe/composition-client" && req.method === "POST") {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        compositionClientObserved = Buffer.concat(chunks).toString() === "composition-client-ready";
        return res.writeHead(compositionClientObserved ? 204 : 422).end();
      }
      if (req.url.startsWith("/api/v1/workbench/plugins/")) return marketFixture(req, res);
      const upstream = request(
        { host: "127.0.0.1", port: 3081, path: req.url, method: req.method, headers: req.headers },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      req.on("aborted", () => upstream.destroy());
      res.on("close", () => upstream.destroy());
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
    proxy.on("upgrade", (req, socket, head) => {
      const upstream = connect(3081, "127.0.0.1", () => {
        upstream.write(
          req.method +
            " " +
            req.url +
            " HTTP/1.1\r\n" +
            req.rawHeaders.reduce((s, v, i) => s + v + (i % 2 ? "\r\n" : ": "), "") +
            "\r\n",
        );
        upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      socket.on("error", () => upstream.destroy());
      upstream.on("error", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
    });
    await new Promise((resolve) => proxy.listen(3091, "127.0.0.1", resolve));
    await writeFile("/tmp/d1-probe-session", cookie, { mode: 0o600 });
    console.log("READY browser proxy, native DSH and controlled member API.");
    if (fixtureBundle) {
      await until(
        () =>
          readFile("/tmp/d1-probe-withdraw").then(
            () => true,
            () => false,
          ),
        900_000,
      );
      assert.equal((await rpc("pluginManager/removeBundle", { name })).application, "applied");
      assert(!(await graph()).some((e) => e.id === name));
      console.log("PASS native removal withdrew the market Client from the boot graph.");
    }
    await until(
      () =>
        readFile("/tmp/d1-probe-done").then(
          () => true,
          () => false,
        ),
      240_000,
    );
    if (authorProjects) assert(compositionClientObserved, "real native browser must execute Client provider and consumer");
  }
} finally {
  proxy?.closeAllConnections();
  proxy?.close();
  origin.closeAllConnections();
  origin.close();
  if (relay.exitCode === null && relay.signalCode === null) {
    const exited = once(relay, "exit");
    relay.kill();
    await exited;
  }
  await rm(home, { recursive: true, force: true });
}
