import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const builder = fileURLToPath(new URL("../install/build-release.mjs", import.meta.url));
const marker = "PRIVATE_SENTINEL";
const workbench = randomUUID();

function environment(root, locale) {
  const env = { ...process.env, LC_ALL: locale, MOTHERSHIP_LOCAL_WORKBENCH_ROOT: root };
  delete env.MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE;
  delete env.MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE;
  return env;
}

async function failure(program, args, env, pattern) {
  const failed = await run(program, args, { env, timeout: 5000 }).catch(error => error);
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, pattern);
  assert.doesNotMatch(failed.stderr, /PRIVATE_SENTINEL|data:text|at file:|node:internal/);
}

test("release CLI and both archives carry standalone launcher messages, never test or signing data", async () => {
  const root = await mkdtemp(join(tmpdir(), "launcher-build-"));
  try {
    const output = join(root, "output");
    const env = environment(root, "en_US.UTF-8");
    for (const locale of ["en_US.UTF-8", "zh_CN"]) {
      const settings = environment(root, locale);
      await failure("node", [builder, root, "!" + marker], settings, /^\[LAUNCHER_RELEASE_ARGUMENTS_INVALID\] Usage: node /);
      await failure("node", [builder, output, "fixture"], {
        ...settings, MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE: join(root, marker), MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE: "1",
      }, /^\[LAUNCHER_RELEASE_SIGNING_KEY_UNAVAILABLE\] Cannot access the signing key\. Check its path and permissions\.\n$/);
      await failure("node", [builder, output, "fixture", join(root, marker)], settings,
        /^\[LAUNCHER_RELEASE_BUILD_FAILED\] Release build failed\. Check inputs, output path and archive tools\.\n$/);
    }
    await run("node", [builder, output, "fixture"], { env });
    const source = join(output, "releases/fixture");
    const version = join(output, "v1");
    for (const [program, args] of [["tar", ["-tzf", join(source, "launcher.tar.gz")]], ["unzip", ["-Z1", join(source, "launcher.zip")]]]) {
      const { stdout } = await run(program, args);
      assert.match(stdout, /src\/messages\.mjs/);
      assert.match(stdout, /src\/diagnostics\.mjs/);
      assert.doesNotMatch(stdout, /__tests__|build-release|signing\.pem/);
    }
    const manifest = JSON.parse(await readFile(join(version, "release.json"), "utf8"));
    assert.equal(manifest.autostart, true);
    assert.equal(manifest.launcherVersion, JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")).version);
    const sh = join(version, "bootstrap.sh");
    const ps = join(version, "bootstrap.ps1");
    const scripts = await Promise.all([sh, ps].map(path => readFile(path, "utf8")));
    assert.equal(scripts[1].charCodeAt(0), 0xfeff);
    const installer = (await readFile(new URL("../install/bootstrap-install.mjs", import.meta.url))).toString("base64");
    for (const script of scripts) {
      assert.ok(script.includes(installer));
      assert.match(script, /toggle-autostart/);
      assert.doesNotMatch(script, /@(?:NODE_TARGETS|NODE_VERSION|INSTALLER_BASE64)@/);
    }
    await run("sh", ["-n", sh]);
    for (const [locale, pattern] of [["en_US.UTF-8", /Invalid pairing code/], ["zh_CN", /配对码无效/], ["fr_FR", /配对码无效/]]) {
      await failure("sh", [sh, "pair", "--platform", "http://localhost", "--workbench", workbench, "--pairing", randomUUID(),
        "--code", marker], environment(root, locale), pattern);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("embedded installer rejects invalid manifests and damaged downloads and suppresses subprocess output", async () => {
  const root = await mkdtemp(join(tmpdir(), "launcher-install-"));
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const env = environment(root, "en");
    const output = join(root, "output");
    await run("node", [builder, output, "fixture"], { env });
    const script = await readFile(join(output, "v1/bootstrap.sh"), "utf8");
    const installer = script.match(/installer="([^"]+)"/)[1];
    const platform = "http://127.0.0.1:" + server.address().port;
    const npm = join(root, "npm.mjs");
    await writeFile(npm, 'console.error("' + marker + '");console.log("' + marker + '");process.exit(1);');
    const args = ["--input-type=module", "--eval", installer, "--", root, npm, platform, "status", workbench];
    const manifest = JSON.parse(await readFile(join(output, "v1/release.json"), "utf8"));
    // Exercise the installer even when the development Node differs from the pinned bootstrap.
    manifest.nodeVersion = (await run("node", ["-p", "process.versions.node"])).stdout.trim();
    const assets = new Map();
    for (const file of ["launcher.tar.gz", "package-lock.json"]) {
      assets.set("/downloads/local-workbench/releases/fixture/" + file, await readFile(join(output, "releases/fixture", file)));
    }
    let stage;
    server.on("request", (request, response) => {
      if (request.url.endsWith("release.json")) return response.end(stage === "manifest" ? marker : JSON.stringify(manifest));
      response.end(stage === "download" ? marker : assets.get(request.url));
    });
    for (const [name, zh, en] of [["manifest", /发行清单无效/, /Invalid launcher manifest/],
      ["download", /大小或摘要不符/, /size or checksum mismatch/], ["npm", /安装依赖失败/, /Dependency installation failed/]]) {
      stage = name;
      await failure("node", args, env, en);
      await failure("node", args, environment(root, "zh-CN"), zh);
    }
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
