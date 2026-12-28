import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { selectMenu, parseInput } from "../install/menu-loader.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = bytes => ({ bytes: Buffer.byteLength(bytes), sha256: digest(bytes) });
const menu = n => 'export function runMenu(){return ' + n + '}';
const platform = "https://example.org";
const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const data = { platform, name: "研发 <>& ' $()", workbench: randomUUID(), os };
const encode = input => Buffer.from(JSON.stringify(input)).toString("base64url");

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "管理 & menu-"));
  const server = createServer();
  const requests = [];
  const state = { body: menu(1), delay: 0 };
  server.on("request", (req, res) => {
    requests.push(req.url);
    if (req.url.endsWith("release.json")) {
      if (state.redirect) return res.writeHead(302, { Location: "/wrong" }).end();
      const release = { format: 1, ...state.manifest, targets: [{ os, arch: state.arch ?? process.arch, ...state.assets }], management: { format: 1, menu: asset(state.expected ?? state.body) } };
      const etag = '"' + digest(JSON.stringify(release)) + '"';
      if (req.headers["if-none-match"] === etag) return res.writeHead(304).end();
      return res.writeHead(200, { etag }).end(JSON.stringify(release));
    }
    assert.equal(req.url, "/downloads/local-workbench/v1/manage.mjs");
    const body = state.body;
    setTimeout(() => res.end(body), state.delay);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  return { state, requests, root, origin, get: () => selectMenu(root, origin) };
}

test("management input is data only and targets one canonical platform, system and workbench", () => {
  assert.deepEqual(parseInput(encode(data)), data);
  for (const override of [{ platform: "http://user@localhost" }, { platform: "https://example.org/path" },
    { workbench: "../escape" }, { os: "wrong" }, { code: "invalid" }, { name: "bad\n" }, { pairing: randomUUID() }])
    assert.throws(() => parseInput(encode({ ...data, ...override })));
});

test("verified same-origin menus use ETags, reject invalid updates and recover the previous version", async t => {
  const { get, root, state, requests, origin } = await setup(t);
  assert.equal((await get()).runMenu(), 1);
  assert.equal((await get()).online, true);
  assert.equal(requests.length, 3);
  state.body = menu(2);
  state.expected = menu(3);
  assert.equal((await get()).runMenu(), 1);
  state.expected = undefined;
  state.body = "export const x = 1";
  assert.equal((await get()).runMenu(), 1);
  state.body = menu(2);
  assert.equal((await get()).runMenu(), 2);
  state.redirect = true;
  const directory = join(root, "cache", digest(origin), "v1");
  await writeFile(join(directory, "current.json"), "damaged");
  const prior = await get();
  assert.equal(prior.online, false);
  assert.equal(prior.runMenu(), 1);
  assert.ok(!requests.includes("/wrong"));
  await assert.rejects(selectMenu(root, origin.replace("127.0.0.1", "localhost")));
  await rm(join(root, "cache"), { recursive: true });
  await symlink(root, join(root, "cache"), "junction");
  await assert.rejects(get());
});

test("a cold start rejects an incompatible manifest or broken file and checks cache ownership", async t => {
  const { get, root, state, origin, requests } = await setup(t);
  state.arch = "unsupported";
  await assert.rejects(get());
  assert.equal(requests.length, 1);
  delete state.arch;
  state.body = "corrupt";
  state.expected = menu(1);
  await assert.rejects(get());
  state.body = menu(1);
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(a.runMenu(), b.runMenu());
  state.redirect = true;
  assert.equal((await get()).runMenu(), 1);
  if (process.getuid) {
    const cache = join(root, "cache", digest(origin), "v1");
    await chmod(join(cache, "current.json"), 0o666);
    await assert.rejects(get());
    await chmod(cache, 0o777);
    state.redirect = false;
    await assert.rejects(get());
  }
});

test("preparing a launcher never runs a linked installation outside the release tree", async t => {
  const { root, origin, state } = await setup(t);
  const { prepare } = await import("../install/bootstrap-install.mjs");
  const releases = join(root, "releases");
  await mkdir(releases);
  await symlink(root, join(releases, "unsafe"), "junction");
  await mkdir(join(root, "src"));
  await writeFile(join(root, ".installed"), "");
  await writeFile(join(root, "src/cli.mjs"), "process.exit(0)");
  state.assets = { launcher: asset("archive"), lockfile: asset("lock") };
  state.manifest = { releaseId: "unsafe", nodeVersion: process.versions.node, npmRegistry: "https://registry.npmmirror.com/" };
  await assert.rejects(prepare(root, "", origin));
});

test("the same release id from a different platform must identify the same archives", async t => {
  const { root, origin, state } = await setup(t);
  const { prepare } = await import("../install/bootstrap-install.mjs");
  const release = join(root, "releases", "shared");
  await mkdir(join(release, "src"), { recursive: true });
  await writeFile(join(release, ".installed"), digest("archive") + ":" + digest("lock"));
  await writeFile(join(release, "src/cli.mjs"), "process.exit(0)");
  state.manifest = { releaseId: "shared", nodeVersion: process.versions.node, npmRegistry: "https://registry.npmmirror.com/" };
  state.assets = { launcher: asset("other"), lockfile: asset("lock") };
  await assert.rejects(prepare(root, "", origin), /CONFLICT/);
  state.assets.launcher = asset("archive");
  assert.equal((await prepare(root, "", origin)).releaseId, "shared");
});

test("the 5 second deadline includes the response body and cannot publish a late download", { timeout: 16000 }, async t => {
  const { get, state } = await setup(t);
  await get();
  state.body = menu(2);
  state.delay = 4000;
  assert.equal((await get()).runMenu(), 2);
  state.body = menu(3);
  state.delay = 5300;
  const start = Date.now();
  const result = await get();
  assert.ok(Date.now() - start < 5250);
  assert.equal(result.runMenu(), 2);
  assert.equal(result.online, false);
  await new Promise(resolve => setTimeout(resolve, 500));
  state.redirect = true;
  assert.equal((await get()).runMenu(), 2);
});

test("release templates open from a renamed file without putting pairing data in command arguments or cache", async t => {
  const { state, root, origin } = await setup(t);
  const output = join(root, "out");
  const run = promisify(execFile);
  const env = { ...process.env, MOTHERSHIP_LOCAL_WORKBENCH_ROOT: root, LANG: "en_US.UTF-8" };
  delete env.MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE;
  delete env.MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE;
  const builder = fileURLToPath(new URL("../install/build-release.mjs", import.meta.url));
  await run("node", [builder, output, "fixture"], { env });
  const get = name => readFile(join(output, "v1", name), "utf8");
  const { management } = JSON.parse(await get("release.json"));
  assert.equal(management.format, 1);
  for (const [key, file] of [["sh", "manage.sh"], ["cmd", "manage.cmd"], ["menu", "manage.mjs"]]) {
    const content = await get(file);
    assert.deepEqual(management[key], asset(content));
    if (key !== "menu") {
      assert.equal(content.split("@WORKBENCH_PAYLOAD@").length, 2);
      assert.equal(content.split("@WORKBENCH_LANGUAGE@").length, 2);
    }
    if (key === "cmd") assert.doesNotMatch(content, /(?<!\r)\n/);
  }
  if (os === "windows" || (await run("node", ["-p", "process.versions.node"])).stdout.trim() !== JSON.parse(await get("release.json")).nodeVersion) return;
  const code = "x".repeat(43);
  const payload = encode({ ...data, platform: origin, code, pairing: randomUUID(), expectedGeneration: 0, expiresAt: new Date().toISOString() });
  const path = join(root, "改名 ' $().command");
  const template = (await get("manage.sh")).replace("@WORKBENCH_PAYLOAD@", payload);
  await writeFile(path, template.replace("@WORKBENCH_LANGUAGE@", "zh-CN"));
  state.body = 'export function runMenu({online,input}){console.log(online, input.name, process.argv.join(","))}';
  for (const online of [true, false]) {
    state.redirect = !online;
    const { stdout, stderr } = await run("sh", [path], { env: { ...env, LC_ALL: "en_US.UTF-8" }, timeout: 8000 });
    if (!online) assert.match(stderr, /正在使用本地菜单/);
    assert.ok(stdout.includes(online + " " + data.name));
    const cache = await readFile(join(root, "cache", digest(origin), "v1/current.json"), "utf8");
    for (const secret of [code, payload]) assert.ok(!(cache + stdout).includes(secret));
  }
  await writeFile(path, template.replace("@WORKBENCH_LANGUAGE@", "en-US"));
  const { stderr } = await run("sh", [path], { env: { ...env, LC_ALL: "zh_CN.UTF-8" }, timeout: 8000 });
  assert.match(stderr, /Using the local menu/);
});
