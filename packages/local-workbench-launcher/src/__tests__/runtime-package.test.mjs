import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { checkFiles, sources } from "../install/runtime-format.mjs";

const run = promisify(execFile);
const builder = fileURLToPath(new URL("../install/build-release.mjs", import.meta.url));
const keyEnv = "MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE";
const sequenceEnv = "MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "本地工作台 release-"));
  const key = join(root, "signing.pem");
  const managed = join(root, "managed");
  const privateKey = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  await writeFile(key, privateKey, { mode: 0o600 });
  await mkdir(managed);
  await writeFile(join(managed, "plugin.mjs"), "export default 1;");
  const build = async (id, sequence) => {
    const output = join(root, id);
    const env = { ...process.env };
    delete env[keyEnv];
    delete env[sequenceEnv];
    if (sequence !== undefined) env[keyEnv] = key;
    if (sequence != null) env[sequenceEnv] = String(sequence);
    await run("node", [builder, output, id, managed], { env });
    const manifest = JSON.parse(await readFile(join(output, "v1/release.json"), "utf8"));
    return { manifest, assets: join(output, "releases", id) };
  };
  return { root, managed, privateKey, build, close: () => rm(root, { recursive: true, force: true }) };
}

test("runtime paths cannot shadow the fixed launcher or collide after extraction", () => {
  const valid = sources.map(path => [path, ""]);
  for (const path of ["src/cli.mjs", "managed/../escape", "managed/CON.txt", "managed/file:stream", "managed/dir\\file",
    "managed/pkg/node_modules/ws/index.js", "managed/pkg/X", "managed/pkg/x/other", "managed/PKG/other"])
    expect(() => checkFiles([...valid, ["managed/pkg/x", ""], [path, ""]])).toThrow();
});

test("legacy distributions remain unsigned, signing requires a positive safe sequence and portable regular files", async () => {
  const f = await fixture();
  try {
    expect((await f.build("legacy")).manifest.runtime).toBeUndefined();
    for (const bad of [null, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) await expect(f.build("bad", bad)).rejects.toThrow();
    for (const name of ["COM1.mjs", "nul", "trailing.", "node_modules"]) {
      await writeFile(join(f.managed, name), "");
      await expect(f.build("bad", 1)).rejects.toThrow();
      await rm(join(f.managed, name));
    }
    await link(join(f.root, "signing.pem"), join(f.managed, "private.pem"));
    await expect(f.build("bad", 1)).rejects.toThrow();
    await rm(join(f.managed, "private.pem"));
    await symlink(join(f.root, "signing.pem"), join(f.managed, "link"));
    await expect(f.build("bad", 1)).rejects.toThrow();
  } finally { await f.close(); }
}, 20_000);

test("published archives support authenticated upgrades, offline recovery, isolated retries and cleanup", async () => {
  const f = await fixture();
  let server;
  try {
    const first = await f.build("initial", 1);
    const again = await f.build("rebuild", 1);
    const initial = first.manifest.runtime;
    expect(again.manifest.runtime.sha256).toBe(initial.sha256);
    const installed = join(f.root, "launcher");
    await mkdir(installed);
    await run("tar", ["-xzf", join(first.assets, "launcher.tar.gz"), "-C", installed]);
    const modules = join(installed, "node_modules");
    await mkdir(modules);
    await writeFile(join(modules, "marker"), "fixed");
    const base = JSON.parse(await readFile(join(installed, "runtime-base.json"), "utf8"));
    expect(base.release).toEqual(initial);
    expect(base.publicKey).toContain("BEGIN PUBLIC KEY");
    expect(JSON.stringify(base)).not.toContain(f.privateKey);
    const { createRuntimeStore } = await import(pathToFileURL(join(installed, "src/install/runtime-package.mjs")).href);
    await writeFile(join(f.managed, "plugin.mjs"), "export default 2;");
    const next = await f.build("update", 2);
    const release = next.manifest.runtime;
    expect(release.baseSha256).toBe(initial.baseSha256);
    expect(release.sha256).not.toBe(initial.sha256);
    expect(release.url).toBe("/downloads/local-workbench/releases/update/runtime.json.gz");
    const archive = await readFile(join(next.assets, "runtime.json.gz"));
    let requests = 0;
    let respond = () => Response.redirect("/elsewhere", 302);
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      requests++;
      if (new URL(request.url).pathname !== release.url) return new Response(null, { status: 404 });
      return respond();
    } });
    const root = join(f.root, "cache");
    const store = () => createRuntimeStore({ root, base, platformOrigin: server.url.origin });
    const initialRun = await store().local(initial.sha256);
    expect(await readFile(join(initialRun.directory, "managed/plugin.mjs"), "utf8")).toBe("export default 1;");
    expect(await realpath(join(initialRun.directory, "node_modules"))).toBe(await realpath(modules));
    await expect(readFile(join(initialRun.directory, "src/cli.mjs"))).rejects.toThrow();
    for (const bad of [{ sequence: 3 }, { signature: initial.signature }, { url: "//other.example" }, { bytes: 2 ** 31 }]) {
      await expect(store().prepare({ ...release, ...bad })).rejects.toMatchObject({ code: "INTEGRITY_FAILED" });
    }
    await expect(store().prepare({ ...release, baseSha256: "0".repeat(64) })).rejects.toMatchObject({ code: "INCOMPATIBLE_BASE" });
    await expect(store().local("../escape")).rejects.toMatchObject({ code: "INTEGRITY_FAILED" });
    expect(requests).toBe(0);
    await expect(store().prepare(release)).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
    expect(requests).toBe(1);
    respond = () => new Response(Buffer.alloc(archive.length));
    await expect(store().prepare(release)).rejects.toMatchObject({ code: "INTEGRITY_FAILED" });
    respond = () => new Response(archive);
    const candidate = await store().prepare(release);
    const retry = await store().prepare(release);
    expect(candidate.directory).not.toBe(retry.directory);
    await server.stop(true);
    const plugin = join(candidate.directory, "managed/plugin.mjs");
    await writeFile(plugin, "tampered");
    const recovered = await store().local(release.sha256);
    expect(recovered.release).toEqual(release);
    expect(await readFile(join(recovered.directory, "managed/plugin.mjs"), "utf8")).toBe("export default 2;");
    await store().cleanup([release.sha256], recovered.directory);
    await expect(readFile(plugin)).rejects.toThrow();
    expect(await readFile(join(recovered.directory, "node_modules/marker"), "utf8")).toBe("fixed");
    const cached = join(root, release.sha256 + ".runtime");
    const damaged = await readFile(cached);
    damaged[damaged.length - 1] ^= 1;
    await writeFile(cached, damaged);
    await expect(store().local(release.sha256)).rejects.toMatchObject({ code: "INTEGRITY_FAILED" });
    await store().cleanup([]);
    expect(await readFile(join(modules, "marker"), "utf8")).toBe("fixed");
    expect((await store().local(initial.sha256)).release).toEqual(initial);
    await writeFile(join(installed, "runtime.json.gz"), archive);
    await expect(store().local(initial.sha256)).rejects.toMatchObject({ code: "INTEGRITY_FAILED" });
  } finally {
    await server?.stop(true);
    await f.close();
  }
}, 20_000);
