import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { buildManagedDirectory } from "./managed-directory.mjs";

const limits = { compressedBytes: 64 * 1024 * 1024, unpackedBytes: 256 * 1024 * 1024, files: 4096 };
const block = 512;

/** Emits a fixed POSIX ustar header for one regular file. Staged output paths are controlled by the build. */
function header(path, size) {
  const bytes = Buffer.alloc(block);
  let name = path;
  if (path.length > 100) {
    const split = path.lastIndexOf("/", 155);
    if (split < 1 || path.length - split - 1 > 100) throw new Error("Cloud release path too long: " + path);
    bytes.write(path.slice(0, split), 345, 155, "ascii");
    name = path.slice(split + 1);
  }
  const octal = (value, offset, width) => bytes.write(value.toString(8).padStart(width - 1, "0"), offset, width - 1, "ascii");
  bytes.write(name, 0, 100, "ascii");
  octal(0o444, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  bytes.fill(0x20, 148, 156);
  bytes.write("0", 156, "ascii");
  bytes.write("ustar\0" + "00", 257, "ascii");
  octal(bytes.reduce((sum, byte) => sum + byte, 0), 148, 7);
  return bytes;
}

async function paths(root, directory = "") {
  const entries = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(entry.name))
      throw new Error("Invalid cloud release entry: " + entry.name);
    const relative = directory + entry.name;
    if (entry.isDirectory()) entries.push(...await paths(root, relative + "/"));
    else if (entry.isFile()) entries.push(relative);
    else throw new Error("Cloud release entries must be regular files: " + relative);
  }
  return entries;
}

/** Packages a staged managed directory with a stable identity and bounded archive size. */
export async function archiveManagedDirectory(root) {
  const files = (await paths(root)).sort();
  if (files.length > limits.files) throw new Error("Too many files in the cloud release");
  const parts = [];
  let size = 2 * block;
  for (const path of files) {
    const data = await readFile(join(root, path));
    const padding = (block - data.length % block) % block;
    size += block + data.length + padding;
    if (size > limits.unpackedBytes) throw new Error("Cloud release exceeds the unpacked size limit");
    parts.push(header(path, data.length), data, Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(2 * block));
  const compressed = gzipSync(Buffer.concat(parts, size), { level: 9 });
  compressed[9] = 255; // Normalize the gzip OS field as part of the content identity.
  if (compressed.length > limits.compressedBytes) throw new Error("Cloud release exceeds the compressed size limit");
  return compressed;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [destination, installedModules] = process.argv.slice(2);
  if (!destination || !installedModules)
    throw new Error("Usage: node packages/dsh-integration/image/build/cloud-release.mjs OUTPUT_DIRECTORY NATIVE_NODE_MODULES");

  const output = resolve(destination);
  const catalog = JSON.parse(await readFile(new URL("../../plugin-image-catalog.json", import.meta.url), "utf8"));
  const managed = JSON.parse(await readFile(new URL("cloud-managed.json", import.meta.url), "utf8"));
  const { format, bootstrapApi } = managed;
  const { dshVersion } = catalog;
  await mkdir(dirname(output), { recursive: true });
  const scratch = await mkdtemp(join(dirname(output), ".mothership-cloud-release-"));
  try {
    const staged = join(scratch, "managed");
    const release = join(scratch, "release");
    await mkdir(staged);
    await buildManagedDirectory(staged, installedModules, { cloud: true });
    // Keep the launcher and local HTTP dependencies in the same immutable release as its plugins.
    for (const name of ["relay.mjs", "managed-overlay.mjs", "plugin-query.mjs", "web-session.mjs"]) {
      await copyFile(new URL("../" + name, import.meta.url), join(staged, name));
    }
    for (const entry of managed.entries) await readFile(join(staged, entry.path));
    await writeFile(join(staged, "managed.json"), JSON.stringify({ ...managed, dshVersion }) + "\n");
    const bundle = await archiveManagedDirectory(staged);
    await mkdir(release);
    await Promise.all([
      writeFile(join(release, "managed.tar.gz"), bundle),
      writeFile(join(release, "release.json"), JSON.stringify({
        format, bootstrapApi, dshVersion, bytes: bundle.length,
        sha256: createHash("sha256").update(bundle).digest("hex"),
      }) + "\n"),
    ]);
    await rename(release, output);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
