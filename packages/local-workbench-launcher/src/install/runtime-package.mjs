import { createPublicKey, randomUUID, verify } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, toNamespacedPath } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { encoded, platformOrigin as canonicalOrigin } from "../transport/platform.mjs";
import { checkFiles, fingerprint, limits, sha256, signedFields } from "./runtime-format.mjs";

const launcher = fileURLToPath(new URL("../../", import.meta.url));
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const headerLimit = 4096;

function failure(code = "INTEGRITY_FAILED") {
  return Object.assign(new Error("Local runtime package rejected."), { code });
}

function validate(release, base, key) {
  if (!release || Object.keys(release).length !== 10 || !digest(release.sha256) || !digest(release.baseSha256) ||
      !digest(release.keyId) || !encoded(release.signature, 64) ||
      !Number.isSafeInteger(release.bytes) || release.bytes < 1 || release.bytes > limits.compressed ||
      !Number.isSafeInteger(release.sequence) || release.sequence < 1 || typeof release.dshVersion !== "string" ||
      !/^[0-9][a-zA-Z0-9.+-]{0,63}$/.test(release.dshVersion) ||
      typeof release.url !== "string" ||
      !/^\/downloads\/local-workbench\/releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/runtime\.json\.gz$/.test(release.url))
    throw failure();
  if (release.format !== 1 || release.bootstrapApi !== 1 || release.baseSha256 !== base.baseSha256 ||
      release.dshVersion !== base.dshVersion || release.keyId !== fingerprint(key))
    throw failure("INCOMPATIBLE_BASE");
  if (!verify(null, signedFields(release), key, Buffer.from(release.signature, "base64url"))) throw failure();
}

async function download(origin, release, signal) {
  const deadline = AbortSignal.timeout(120_000);
  try {
    const response = await fetch(origin + release.url, { redirect: "error",
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw failure("DOWNLOAD_FAILED");
    }
    const bytes = Buffer.alloc(release.bytes);
    let offset = 0;
    for await (const chunk of response.body) {
      if (offset + chunk.length > bytes.length) throw failure();
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== bytes.length) throw failure();
    return bytes;
  } catch (error) {
    if (error.code === "INTEGRITY_FAILED") throw error;
    throw failure("DOWNLOAD_FAILED");
  }
}

async function readBounded(path, limit) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > limit) throw failure();
  return readFile(path);
}

async function checkRoot(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw failure();
}

/** Only the immutable launcher supplies the trust anchor and native dependencies. The supervisor
 * serializes cache operations under its instance lock, and may keep a previous process running. */
export function createRuntimeStore({ base, platformOrigin, root: cacheRoot, signal }) {
  // Windows mkdtemp needs an explicit long path. Cleanup must compare paths in the same form.
  const root = toNamespacedPath(cacheRoot);
  const origin = canonicalOrigin(platformOrigin);
  const initial = Object.freeze({ ...base?.release });
  let key;
  try {
    key = createPublicKey(base.publicKey);
    if (key.asymmetricKeyType !== "ed25519") throw failure();
    validate(initial, initial, key);
  } catch { throw failure(); }

  async function unpack(release, bytes, save) {
    if (bytes.length !== release.bytes || sha256(bytes) !== release.sha256) throw failure();
    const data = JSON.parse(gunzipSync(bytes, { maxOutputLength: limits.json }).toString("utf8"));
    if (data.sequence !== release.sequence) throw failure();
    checkFiles(data.files);
    // Never execute a previously extracted tree. In particular, it might contain extra modules
    // or a replaced dependency link, even when every file in the signed manifest is unchanged.
    const directory = await mkdtemp(join(root, release.sha256 + ".run-"));
    try {
      await mkdir(join(directory, "managed"), { mode: 0o700 });
      for (const [path, encoded] of data.files) {
        signal?.throwIfAborted();
        const content = Buffer.from(encoded, "base64");
        if (content.toString("base64") !== encoded) throw failure();
        const target = join(directory, path);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, content, { mode: 0o600, flag: "wx" });
      }
      await symlink(join(launcher, "node_modules"), join(directory, "node_modules"), "junction");
      if (save) await cache(release, bytes);
      return { directory, release };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async function cache(release, bytes) {
    // The descriptor and archive form one atomic record even on retries of the same digest.
    const stage = join(root, ".stage-" + randomUUID());
    try {
      await writeFile(stage, Buffer.concat([Buffer.from(JSON.stringify(release) + "\n"), bytes]),
        { mode: 0o600, flag: "wx", flush: true });
      await rename(stage, join(root, release.sha256 + ".runtime"));
    } finally { await rm(stage, { force: true }); }
  }

  async function prepare(descriptor) {
    const release = { ...descriptor };
    validate(release, initial, key);
    const bytes = await download(origin, release, signal);
    try {
      await checkRoot(root);
      return await unpack(release, bytes, true);
    } catch { throw failure(); }
  }

  // A later resume can run a different launcher with the same base. Keep the first package
  // in this binding's cache so it remains available after a rollback or an interrupted update.
  async function seed() {
    await checkRoot(root);
    const bytes = await readBounded(join(launcher, "runtime.json.gz"), initial.bytes);
    if (bytes.length !== initial.bytes || sha256(bytes) !== initial.sha256) throw failure();
    await cache(initial, bytes);
  }

  async function local(id) {
    try {
      if (!digest(id)) throw failure();
      await checkRoot(root);
      if (id === initial.sha256) {
        const bytes = await readBounded(join(launcher, "runtime.json.gz"), initial.bytes);
        return await unpack(initial, bytes, false);
      }
      const record = await readBounded(join(root, id + ".runtime"), limits.compressed + headerLimit);
      const end = record.indexOf(10);
      if (end < 1 || end >= headerLimit) throw failure();
      const release = JSON.parse(record.subarray(0, end).toString("utf8"));
      if (id !== release.sha256) throw failure();
      validate(release, initial, key);
      return await unpack(release, record.subarray(end + 1), false);
    } catch (error) {
      if (error.code === "INCOMPATIBLE_BASE") throw error;
      throw failure();
    }
  }

  async function cleanup(keep, activeDirectory) {
    await checkRoot(root);
    for (const name of await readdir(root)) {
      const path = join(root, name);
      if (path === activeDirectory) continue;
      const cached = /^([a-f0-9]{64})\.runtime$/.exec(name);
      if (cached && keep.includes(cached[1])) continue;
      const run = /^([a-f0-9]{64})\.run-[a-zA-Z0-9]{6}$/.exec(name);
      if (run && !activeDirectory && keep.includes(run[1])) continue;
      // rm unlinks junctions and symlinks without descending into their targets.
      if (run || cached || /^\.stage-[a-f0-9-]{36}$/.test(name)) await rm(path, { recursive: !!run, force: true });
    }
  }
  return { seed, prepare, local, cleanup };
}
