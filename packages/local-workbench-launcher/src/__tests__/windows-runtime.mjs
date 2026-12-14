import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { fingerprint, sha256, signedFields, sources } from "../install/runtime-format.mjs";

// Use Node's real Windows filesystem bindings, including mkdtemp and the dependency junction.
const dir = await mkdtemp(join(tmpdir(), "launcher test-"));
try {
  const launcher = join(dir, "launcher");
  for (const name of ["install", "transport"])
    await cp(new URL("../" + name, import.meta.url), join(launcher, "src", name), { recursive: true });
  const { createRuntimeStore } = await import(pathToFileURL(join(launcher, "src/install/runtime-package.mjs")).href);
  await mkdir(join(launcher, "node_modules"));
  await writeFile(join(launcher, "node_modules/marker"), "fixed");

  const files = sources.map(name => [name, Buffer.from("process.stdout.write('started')").toString("base64")]);
  const bytes = gzipSync(JSON.stringify({ sequence: 1, files }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const release = { format: 1, bootstrapApi: 1, dshVersion: "1", baseSha256: sha256("base"),
    keyId: fingerprint(publicKey), sha256: sha256(bytes), bytes: bytes.length, sequence: 1,
    url: "/downloads/local-workbench/releases/test/runtime.json.gz" };
  release.signature = sign(null, signedFields(release), privateKey).toString("base64url");
  const base = { release, publicKey: publicKey.export({ type: "spki", format: "pem" }) };
  await writeFile(join(launcher, "runtime.json.gz"), bytes);
  const root = join(dir, "Mothership", "LocalWorkbenches", "instances", sha256("origin"), randomUUID(), "runtime", sha256("binding"));
  const store = createRuntimeStore({ base, root, platformOrigin: "http://localhost" });
  await store.seed();
  const first = await store.local(release.sha256);
  const active = await store.local(release.sha256);
  assert.ok(active.directory.length > 260);
  await store.cleanup([release.sha256], active.directory);
  await assert.rejects(readFile(join(first.directory, "node_modules/marker")), { code: "ENOENT" });
  assert.equal(await readFile(join(active.directory, "node_modules/marker"), "utf8"), "fixed");
  const output = execFileSync(process.execPath, [join(active.directory, sources[0])],
    { cwd: active.directory, encoding: "utf8", timeout: 10000 });
  assert.equal(output, "started");
  console.log("PASS signed runtime extraction, cleanup and child startup", process.arch, active.directory.length);
} finally {
  await rm(dir, { recursive: true, force: true });
}
