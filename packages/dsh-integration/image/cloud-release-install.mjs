import { createHash, createHmac } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import tar from "tar-stream";

export const bootstrapApi = 1;
export const releaseRoot = "/opt/mothership/releases";
export const releaseDigest = /^[a-f0-9]{64}$/;
export const releaseInstance = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const compressedLimit = 64 * 1024 * 1024;
const extractedLimit = 256 * 1024 * 1024;
const entryLimit = 4096;
const endSize = 1024;
const identifier = /^[a-z][a-z0-9-]{0,79}$/;

/** Carries a bounded error code across the installer IPC boundary. */
export class ReleaseError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** Checks an exact release descriptor against the native DSH version in this image. */
export function checkRelease(value, dshVersion) {
  const fields = ["format", "bootstrapApi", "dshVersion", "sha256", "bytes"];
  if (!value || typeof value !== "object" || Object.keys(value).length !== fields.length ||
      !fields.every(key => Object.hasOwn(value, key)) || typeof value.sha256 !== "string" ||
      !releaseDigest.test(value.sha256) || !Number.isSafeInteger(value.bytes) ||
      value.bytes < 1 || value.bytes > compressedLimit)
    throw new ReleaseError("INTEGRITY_FAILED");
  if (value.format !== 1 || value.bootstrapApi !== bootstrapApi || value.dshVersion !== dshVersion)
    throw new ReleaseError("INCOMPATIBLE_BASE");
  return value;
}

function safePath(name) {
  return typeof name === "string" && name.length <= 250 &&
    name.split("/").every(segment => /^[A-Za-z0-9_@.-]{1,120}$/.test(segment) && segment !== "." && segment !== "..");
}

async function readManifest(path, dshVersion) {
  const entrypoint = await lstat(join(path, "relay.mjs"));
  if (!entrypoint.isFile() || !entrypoint.size) throw new ReleaseError("INTEGRITY_FAILED");
  const location = join(path, "managed.json");
  const stat = await lstat(location);
  if (!stat.isFile() || stat.size > 64 * 1024) throw new ReleaseError("INTEGRITY_FAILED");
  const { format, bootstrapApi: api, dshVersion: version, entries, disabledNativeIds } =
    JSON.parse(await readFile(location, "utf8"));
  if (format !== 1 || api !== bootstrapApi || version !== dshVersion ||
    !Array.isArray(entries) || entries.length < 1 || entries.length > 64 ||
    !Array.isArray(disabledNativeIds) || disabledNativeIds.length > 64 ||
    !disabledNativeIds.every(id => typeof id === "string" && identifier.test(id)) ||
    new Set(disabledNativeIds).size !== disabledNativeIds.length)
    throw new ReleaseError("INTEGRITY_FAILED");

  const seen = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !identifier.test(entry.id) || seen.has(entry.id) ||
      !safePath(entry.path) || !entry.path.endsWith(".mjs") || !["appearance", "resources"].includes(entry.when) ||
      !["none", "consoleOrigin", "runtimeRoot"].includes(entry.config) ||
      !(await lstat(join(path, entry.path))).isFile())
      throw new ReleaseError("INTEGRITY_FAILED");
    seen.add(entry.id);
  }
  return { format, bootstrapApi: api, dshVersion: version, entries, disabledNativeIds };
}

async function syncFile(path) {
  const handle = await open(path, "r");
  try { await handle.sync(); }
  finally { await handle.close(); }
}

async function unpack(path, directory) {
  let bytes = 0;
  let expectedBytes = endSize;
  let files = 0;
  let tail = Buffer.alloc(0);
  const directories = new Set([directory]);
  const seen = new Set();
  const limit = new Transform({ transform(chunk, _encoding, done) {
    bytes += chunk.length;
    if (bytes > extractedLimit) { done(new ReleaseError("INTEGRITY_FAILED")); return; }
    tail = chunk.length >= endSize ? chunk.subarray(-endSize) : Buffer.concat([tail, chunk]).subarray(-endSize);
    done(null, chunk);
  } });
  const archive = tar.extract();
  archive.on("entry", (header, stream, next) => {
    const receive = async () => {
      // The build emits regular USTAR files only. PAX/other hidden entries add bytes and fail the final size check.
      if (++files > entryLimit || header.type !== "file" || !safePath(header.name) ||
        !Number.isSafeInteger(header.size) || header.size < 0 || seen.has(header.name))
        throw new ReleaseError("INTEGRITY_FAILED");
      seen.add(header.name);
      expectedBytes += 512 + Math.ceil(header.size / 512) * 512;
      if (expectedBytes > extractedLimit) throw new ReleaseError("INTEGRITY_FAILED");
      const target = join(directory, header.name);
      await mkdir(dirname(target), { recursive: true, mode: 0o755 });
      for (let path = dirname(target); !directories.has(path); path = dirname(path)) directories.add(path);
      await pipeline(stream, createWriteStream(target, { flags: "wx", mode: 0o444 }));
      await syncFile(target);
    };
    void receive().then(() => next(), error => next(error));
  });
  const gunzip = createGunzip();
  const compressed = await open(path, "r");
  const trailer = Buffer.alloc(4);
  let compressedSize;
  try {
    compressedSize = (await compressed.stat()).size;
    if (compressedSize < 18 || (await compressed.read(trailer, 0, trailer.length, compressedSize - trailer.length)).bytesRead !== trailer.length)
      throw new ReleaseError("INTEGRITY_FAILED");
  } finally { await compressed.close(); }
  await pipeline(createReadStream(path), gunzip, limit, archive);
  // zlib accepts zero padding after a complete gzip member; the deterministic format does not.
  if (gunzip.bytesWritten !== compressedSize || trailer.readUInt32LE() !== bytes ||
      bytes !== expectedBytes || tail.length !== endSize || tail.some(byte => byte !== 0))
    throw new ReleaseError("INTEGRITY_FAILED");
  for (const directory of [...directories].reverse()) await syncFile(directory);
}

async function downloadBundle(origin, release, target, download, instanceId, key) {
  const url = new URL("/downloads/cloud-dsh/v1/bundles/" + release.sha256, origin);
  const signal = AbortSignal.timeout(60_000);
  try {
    const time = Date.now();
    const proof = createHmac("sha256", key).update(["cloud-dsh", instanceId, release.sha256, time].join(":")).digest("base64url");
    const response = await download(url, {
      redirect: "error", signal, headers: { Authorization: "Mothership " + [instanceId, time, proof].join(".") },
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new ReleaseError(response.status === 404 ? "RELEASE_CHANGED" : "DOWNLOAD_FAILED");
    }
    const hash = createHash("sha256");
    let size = 0;
    const verify = new Transform({ transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > release.bytes) { done(new ReleaseError("INTEGRITY_FAILED")); return; }
      hash.update(chunk);
      done(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(target, { flags: "wx", mode: 0o600 }), { signal });
    if (size !== release.bytes || hash.digest("hex") !== release.sha256)
      throw new ReleaseError("INTEGRITY_FAILED");
  } catch (error) {
    throw error instanceof ReleaseError ? error : new ReleaseError("DOWNLOAD_FAILED");
  }
}

/** Owns the atomic boot record and verified runtime directories under a dedicated UID. */
export async function createReleaseStore({ root, origin, dshVersion, instanceId, key, download = fetch }) {
  const originUrl = new URL(origin);
  if (!["https:", "http:"].includes(originUrl.protocol) || originUrl.username || originUrl.password ||
      originUrl.pathname !== "/" || originUrl.search || originUrl.hash)
    throw new Error("Invalid cloud DSH release origin");
  const selection = join(root, "selection.json");
  const directory = sha256 => {
    if (typeof sha256 !== "string" || !releaseDigest.test(sha256)) throw new ReleaseError("INTEGRITY_FAILED");
    return join(root, sha256);
  };
  const remove = path => rm(path, { recursive: true, force: true });
  for (const name of await readdir(root)) if (name.startsWith(".stage-")) await remove(join(root, name));

  return {
    async read() {
      const value = await readFile(selection, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (value === null) return null;
      const { format, ...state } = JSON.parse(value);
      if (format !== 1) throw new ReleaseError("INTEGRITY_FAILED");
      for (const digest of [state.selectedSha256, state.previousSha256]) if (digest !== null) directory(digest);
      return state;
    },
    async local(sha256) {
      return readManifest(directory(sha256), dshVersion);
    },
    async prepare(input) {
      const release = checkRelease(input, dshVersion);
      const target = directory(release.sha256);
      if (await lstat(target).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      })) return readManifest(target, dshVersion);

      const staging = await mkdtemp(join(root, ".stage-"));
      const archive = join(staging, "archive.gz");
      const unpacked = join(staging, "unpacked");
      try {
        await downloadBundle(originUrl, release, archive, download, instanceId, key);
        await mkdir(unpacked, { mode: 0o755 });
        await unpack(archive, unpacked);
        const manifest = await readManifest(unpacked, dshVersion);
        await chmod(unpacked, 0o755);
        await rename(unpacked, target);
        await syncFile(root);
        return manifest;
      } catch (error) {
        throw error instanceof ReleaseError ? error : new ReleaseError("INTEGRITY_FAILED");
      } finally {
        await remove(staging);
      }
    },
    async save(state) {
      for (const digest of [state.selectedSha256, state.previousSha256]) if (digest !== null) directory(digest);
      const staging = await mkdtemp(join(root, ".stage-"));
      try {
        const path = join(staging, "selection.json");
        const handle = await open(path, "wx", 0o600);
        try {
          await handle.writeFile(JSON.stringify({ ...state, format: 1 }));
          await handle.sync();
        } finally { await handle.close(); }
        await rename(path, selection);
        await syncFile(root);
      } finally { await remove(staging); }
    },
    async cleanup(keep) {
      for (const digest of keep) directory(digest);
      for (const name of await readdir(root)) {
        if (releaseDigest.test(name) && !keep.includes(name)) await remove(join(root, name));
      }
    },
  };
}
