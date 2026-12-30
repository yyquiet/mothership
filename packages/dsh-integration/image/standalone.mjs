import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { exportDirectoryName } from "@mothership/plugins/export-name";
import { defaultBrand, parseBrand } from "@mothership/ui/brand";
import { header } from "./ustar.mjs";

const MiB = 1024 ** 2;
const json = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const hash = value => createHash("sha256").update(value).digest("hex");
function fail(code) { throw Object.assign(Error(code), { code }); }
function check(ok) {
  if (!ok) fail("APP_EXPORT_INTEGRITY_FAILED");
}

let cached;
async function assets() {
  // Both managed releases carry the same prebuilt bytes. Only the source checkout has build scripts.
  cached ??= readFile(new URL("./standalone.json", import.meta.url), "utf8").catch(async error => {
    if (error.code !== "ENOENT") throw error;
    const { buildStandaloneAssets } = await import(new URL("./build/standalone-assets.mjs", import.meta.url).href);
    return buildStandaloneAssets();
  }).then(JSON.parse);
  return cached;
}

export function projectStandaloneBrand(value) {
  if (value === null) return { brand: defaultBrand, fallback: false };
  const valid = parseBrand(value);
  if (!valid) return { brand: defaultBrand, fallback: true };
  const { name, title, logo, favicon, preset, primary } = valid;
  const brand = Object.fromEntries(Object.entries({ name, title, logo, favicon, preset, primary }).filter(([, v]) => v !== undefined));
  return { brand, fallback: false };
}

export async function standaloneDescriptor(value) {
  const { files, appearance } = await assets();
  const { dependencies, version } = JSON.parse(files["package.json"]);
  const nodeVersion = /^FROM node:(\d+\.\d+\.\d+)-/.exec(files.Dockerfile)?.[1];
  check(nodeVersion);
  return {
    formatVersion: 1, templateVersion: version, buildVersion: "3",
    nodeVersion, dshVersion: dependencies["@deepseek-ai/dsh"], pnpmVersion: dependencies.pnpm,
    templateSha256: hash(json(files)), appearanceSha256: hash(Buffer.from(appearance, "base64")),
    brandSha256: hash(json(projectStandaloneBrand(value).brand)), patchSha256: hash(files["config/standalone.patch.yml"]),
  };
}

// Emit the manifest last so the verifier can reconstruct it entirely from trusted metadata and measured sizes.
async function* entries({ name, version, description, brand, plugins }) {
  const data = await assets();
  const descriptor = await standaloneDescriptor(brand);
  const prefix = exportDirectoryName({ name, version, description, ...descriptor, plugins }) + "/";
  const files = [];
  const manifest = { name, version, description, ...descriptor, plugins: files };
  check(plugins.length >= 1 && plugins.length <= 50);
  check(new Set([data.name, ...plugins.map(plugin => plugin.name)]).size === plugins.length + 1);
  for (const [path, text] of Object.entries(data.files)) yield { path: prefix + path, bytes: Buffer.from(text) };
  yield { path: prefix + "config/brand.json", bytes: json(projectStandaloneBrand(brand).brand) };
  const appearance = Buffer.from(data.appearance, "base64");
  const first = "plugins/mothership-appearance.tgz";
  files.push({ name: data.name, version: data.version, path: first, bytes: appearance.length, sha256: descriptor.appearanceSha256 });
  yield { path: prefix + first, bytes: appearance };
  for (const [index, plugin] of plugins.entries()) {
    const path = "plugins/bundle-" + String(index + 1).padStart(3, "0") + ".tgz";
    const entry = { path: prefix + path, plugin, index };
    yield entry;
    files.push({ name: plugin.name, version: plugin.version, path, bytes: entry.size, sha256: plugin.sha256 });
  }
  yield { path: prefix + "manifest.json", bytes: json(manifest) };
}

function metadata(entry, size, options) {
  check(Number.isSafeInteger(size) && size > 0);
  if (entry.plugin) {
    check(size <= (options.maxBundleBytes ?? 100 * MiB));
    check(entry.plugin.size === undefined || size === entry.plugin.size);
  } else check(size === entry.bytes.length);
  entry.size = size;
  // BuildKit may reuse a previous context file with the same size and mtime, even
  // across directories. Derive a stable time from its content, never the wall clock.
  // Full digests remain mandatory during verification and on the target machine.
  const digest = entry.plugin?.sha256 ?? hash(entry.bytes);
  const mtime = 631152000 + (Number.parseInt(digest.slice(0, 8), 16) >>> 2);
  return header(entry.path, size, entry.path.endsWith(".sh") ? 0o755 : 0o644, mtime);
}

function measure() {
  const digest = createHash("sha256");
  let bytes = 0;
  return {
    update(chunk) {
      bytes += chunk.length;
      if (bytes > 500 * MiB) fail("APP_EXPORT_SIZE_LIMIT");
      digest.update(chunk);
    },
    receipt: () => ({ bytes, artifactSha256: digest.digest("hex") }),
  };
}

async function* tar(options) {
  let total = 1024;
  for await (const entry of entries(options)) {
    options.signal?.throwIfAborted();
    const bytes = entry.bytes ?? entry.plugin.bytes;
    const size = bytes?.length ?? entry.plugin.size;
    yield metadata(entry, size, options);
    const padding = (512 - size % 512) % 512;
    total += 512 + size + padding;
    if (total > 600 * MiB) fail("APP_EXPORT_SIZE_LIMIT");
    if (bytes) {
      if (entry.plugin) check(hash(bytes) === entry.plugin.sha256);
      yield bytes;
    } else {
      const file = await open(entry.plugin.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        check(stat.isFile() && stat.size === size);
        const digest = createHash("sha256");
        let read = 0;
        for await (const chunk of file.createReadStream({ autoClose: false, signal: options.signal })) {
          read += chunk.length;
          check(read <= size);
          digest.update(chunk);
          yield chunk;
        }
        check(read === size && digest.digest("hex") === entry.plugin.sha256);
      } finally { await file.close(); }
    }
    yield Buffer.alloc(padding);
  }
  yield Buffer.alloc(1024);
}

export async function buildStandaloneArchive(options) {
  const file = await open(options.output, "wx", 0o600);
  const count = measure();
  try {
    await pipeline(tar(options), createGzip(), async function* (stream) {
      for await (const chunk of stream) {
        count.update(chunk);
        yield chunk;
      }
    }, file.createWriteStream(), { signal: options.signal });
    return count.receipt();
  } catch (error) {
    await rm(options.output, { force: true });
    throw error;
  } finally { await file.close(); }
}

// Compare the complete canonical USTAR header, including path, type, size, permissions and checksum.
// No general tar extensions, symlinks, duplicate paths, padding payloads or undeclared files can pass.
async function verifyTar(stream, options) {
  const iterator = stream[Symbol.asyncIterator]();
  let available = Buffer.alloc(0);
  let total = 0;
  async function take(length) {
    total += length;
    check(total <= 600 * MiB);
    const result = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length;) {
      if (!available.length) {
        const next = await iterator.next();
        check(!next.done);
        available = next.value;
      }
      const consumed = available.copy(result, offset);
      offset += consumed;
      available = available.subarray(consumed);
    }
    return result;
  }
  for await (const entry of entries(options)) {
    options.signal?.throwIfAborted();
    const block = await take(512);
    const size = Number.parseInt(block.toString("ascii", 124, 135), 8);
    check(block.equals(metadata(entry, size, options)));
    const data = await take(size);
    if (entry.plugin) {
      check(hash(data) === entry.plugin.sha256);
      await options.inspect(data, entry.index);
    } else check(data.equals(entry.bytes));
    check(!(await take((512 - size % 512) % 512)).some(Boolean));
  }
  check(!(await take(1024)).some(Boolean));
  check(!available.length && (await iterator.next()).done);
  return total;
}

export async function verifyStandaloneArchive(options) {
  const count = measure();
  const gunzip = createGunzip();
  let trailer = Buffer.alloc(0);
  const total = await pipeline(options.source, async function* (stream) {
    for await (const part of stream) {
      const chunk = Buffer.from(part.buffer, part.byteOffset, part.byteLength);
      count.update(chunk);
      trailer = chunk.length >= 4 ? chunk.subarray(-4) : Buffer.concat([trailer, chunk]).subarray(-4);
      yield chunk;
    }
  }, gunzip, stream => verifyTar(stream, options), { signal: options.signal });
  const receipt = count.receipt();
  check(gunzip.bytesWritten === receipt.bytes && trailer.readUInt32LE() === total);
  return receipt;
}
