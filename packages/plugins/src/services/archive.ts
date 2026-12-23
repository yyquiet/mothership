import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { extract } from "tar-stream";
import type { PluginArchiveInspection } from "../../contracts";
import { inspectManifest } from "./manifest";
import { PatchRows } from "./patch";
import { PluginInspectionError, reject, type ArchiveIndex, type InspectionOptions } from "./inspection-types";

export { PatchRows };
export { validName, validVersion } from "./package-index";

export const defaultArchiveLimits = Object.freeze({
  compressedBytes: 100 * 1024 ** 2,
  unpackedBytes: 256 * 1024 ** 2,
  fileBytes: 50 * 1024 ** 2,
  files: 5000,
});

/** Reads operator-owned process settings; previously frozen artifacts retain the independently bounded default envelope. */
export function readDeploymentLimits(env: Record<string, string | undefined>) {
  const limits = { ...defaultArchiveLimits } as import("./inspection-types").ArchiveLimits;
  for (const [key, suffix] of Object.entries({ compressedBytes: "COMPRESSED_BYTES", unpackedBytes: "UNPACKED_BYTES", fileBytes: "FILE_BYTES", files: "FILES" }) as [keyof typeof limits,string][]) {
    const setting = "MOTHERSHIP_PLUGIN_" + suffix;
    const raw = env[setting];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value > defaultArchiveLimits[key]) throw Error("Invalid " + setting);
    limits[key] = value;
  }
  return Object.freeze(limits);
}

/** Tracks implicit parent directories too, to detect file/directory and spelling collisions in either order. */
function indexPaths(maxNodes: number) {
  let nodes = 0;
  type PathNode = { original: string; directory: boolean; explicit: boolean; children?: Map<string, PathNode> };
  const roots = new Map<string, PathNode>();
  return (name: string, directory: boolean) => {
    if (directory && name.endsWith("/")) name = name.slice(0, -1);
    // oxlint-disable-next-line no-control-regex -- 拒绝归档路径中的控制字符。
    if (name.length > 4096 || /[\\:\x00-\x1f\x7f\uFFFD]/u.test(name)) reject("archive-path");
    const parts = name.split("/");
    if (
      parts[0] !== "package" ||
      (parts.length === 1 && !directory) ||
      parts.some((p) => !p || p === "." || p === ".." || p.length > 255)
    )
      reject("archive-path");
    let siblings = roots;
    for (const [i, part] of parts.entries()) {
      const key = part.normalize("NFC").toUpperCase().normalize("NFC");
      const last = i === parts.length - 1;
      const isDir = !last || directory;
      const known = siblings.get(key);
      if (known && (part !== known.original || known.directory !== isDir || (last && known.explicit)))
        reject("archive-path");
      if (!known && ++nodes > maxNodes) reject("archive-limit");
      const node = known ?? { original: part, directory: isDir, explicit: false };
      if (!known) siblings.set(key, node);
      if (last) node.explicit = true;
      else siblings = node.children ??= new Map();
    }
    return parts.slice(1).join("/");
  };
}

/** Inspects gzip/tar bytes in one pass. Limits apply before buffering each entry or parsing any candidate source. */
export async function readPluginArchive(
  input: Uint8Array | ReadableStream<Uint8Array>,
  options: Pick<InspectionOptions, "limits" | "signal" | "deadline">,
) {
  const checkDeadline = () => {
    options.signal?.throwIfAborted();
    if (options.deadline !== undefined && Date.now() >= options.deadline)
      throw new DOMException("Plugin inspection deadline exceeded", "TimeoutError");
  };
  checkDeadline();
  const limits = options.limits ?? defaultArchiveLimits;
  for (const k of Object.keys(defaultArchiveLimits) as (keyof typeof limits)[]) {
    if (!Number.isSafeInteger(limits[k]) || limits[k] < 1) reject("archive-limit");
  }
  if (input instanceof Uint8Array && input.length > limits.compressedBytes) reject("archive-limit");
  const hash = createHash("sha256");
  let compressed = 0,
    expanded = 0,
    unpackedBytes = 0,
    entries = 0;
  const files: ArchiveIndex = new Map();
  // Preserve all regular-file slots while bounding explicit directories and retained implicit parents.
  const register = indexPaths(1 + 4 * limits.files);
  const maxEntries = 1 + 2 * limits.files;
  let totalEntries = 0;
  const reader = extract();
  reader.on("entry", (header, stream, next) => {
    try {
      if (++totalEntries > maxEntries) reject("archive-limit");
      const directory = header.type === "directory";
      if (!directory && ++entries > limits.files) reject("archive-limit");
      if (
        (!directory && header.type !== "file") ||
        (directory && header.size) ||
        header.linkname ||
        Object.keys(header.pax ?? {}).some((key) => /sparse/i.test(key))
      )
        reject("archive-type");
      const path = register(header.name, directory);
      const size = header.size ?? 0;
      if (!Number.isSafeInteger(size) || size < 0 || size > limits.fileBytes) reject("archive-limit");
      const chunks: Buffer[] = [];
      const fileHash = createHash("sha256");
      let received = 0;
      stream.on("data", (data) => {
        if (!Buffer.isBuffer(data)) {
          reader.destroy(new PluginInspectionError("invalid-archive"));
          return;
        }
        received += data.length;
        unpackedBytes += data.length;
        if (received > size || unpackedBytes > limits.unpackedBytes) {
          reader.destroy(new PluginInspectionError("archive-limit"));
          return;
        }
        fileHash.update(data);
        chunks.push(data);
      });
      stream.once("end", () => {
        if (received !== size) return next(new PluginInspectionError("invalid-archive"));
        if (!directory) files.set(path, { bytes: Buffer.concat(chunks, size), sha256: fileHash.digest("hex"), mode: (header.mode ?? 0) & 0o111 ? 0o755 : 0o644 });
        next();
      });
      stream.resume();
    } catch (error) {
      next(error as Error);
    }
  });
  const source = input instanceof Uint8Array ? Readable.from([input]) : Readable.from(input);
  try {
    await pipeline(
      source,
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          compressed += chunk.length;
          if (compressed > limits.compressedBytes) return callback(new PluginInspectionError("archive-limit"));
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createGunzip(),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          expanded += chunk.length;
          if (expanded > limits.unpackedBytes) return callback(new PluginInspectionError("archive-limit"));
          callback(null, chunk);
        },
      }),
      reader,
      { signal: options.signal },
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof PluginInspectionError) throw error;
    reject("invalid-archive");
  }
  checkDeadline();
  return { files, sha256: hash.digest("hex"), compressed, unpackedBytes };
}

/** Inspect without execution. Pass one fresh PatchRows per ordered application preview and discard it on failure. */
export async function inspectPluginArchive(
  input: Uint8Array | ReadableStream<Uint8Array>,
  options: InspectionOptions,
  applicationRows?: PatchRows,
): Promise<PluginArchiveInspection> {
  if (!options?.compatibility || options.compatibility.dshVersion !== options.dshVersion) reject("dsh-version");
  const { files, sha256, compressed, unpackedBytes } = await readPluginArchive(input, options);
  const { name, ...manifest } = inspectManifest(files, options, applicationRows);
  return {
    name,
    unpackedBytes,
    definition: {
      format: 1,
      ...manifest,
      sha256,
      size: compressed,
      files: Array.from(files, ([path, file]) => ({ path, size: file.bytes.length, sha256: file.sha256 })).sort(
        (a, b) => (a.path < b.path ? -1 : 1),
      ),
    },
  };
}
