import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const [archive, selected, shape] = process.argv.slice(2);
const [platform, layers] = shape.split(" ");
const digest = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
function requireMatch(condition) {
  if (!condition) throw Error("Saved image differs from the verified platform image");
}
function blobPath(id) {
  requireMatch(/^sha256:[a-f0-9]{64}$/.test(id));
  return "blobs/sha256/" + id.slice(7);
}
const read = (path) =>
  execFileSync("tar", ["-xOf", archive, path], { maxBuffer: 16 * 1024 * 1024 });

// Docker's compatibility manifest names the raw configuration loaded by classic daemons.
const entries = JSON.parse(read("manifest.json"));
requireMatch(entries.length === 1);
const [entry] = entries;
requireMatch(/^(?:blobs\/sha256\/[a-f0-9]{64}|[a-f0-9]{64}\.json)$/.test(entry.Config));
const configBytes = read(entry.Config);
const configId = digest(configBytes);
const config = JSON.parse(configBytes);
const [os, arch, variant] = platform.split("/");
const diffIds = config.rootfs.diff_ids ?? [];
requireMatch(
  config.os === os && config.architecture === arch && (!variant || variant === config.variant),
);
requireMatch(
  JSON.stringify(diffIds) === JSON.stringify(JSON.parse(layers) ?? []) &&
    entry.Layers.length === diffIds.length,
);

if (selected !== configId) {
  // The platform descriptor was resolved from the verified immutable source, independently of the saved tag.
  const manifestBytes = read(blobPath(selected));
  requireMatch(digest(manifestBytes) === selected);
  const manifest = JSON.parse(manifestBytes);
  const index = JSON.parse(read("index.json"));
  requireMatch(index.manifests.length === 1 && index.manifests[0].digest === selected);
  requireMatch(manifest.config.digest === configId && entry.Config === blobPath(configId));
  requireMatch(
    JSON.stringify(manifest.layers.map((layer) => blobPath(layer.digest))) ===
      JSON.stringify(entry.Layers),
  );
}
console.log(configId);
