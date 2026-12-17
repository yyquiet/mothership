import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const [archive, selected, shape] = process.argv.slice(2);
class ImageMismatch extends Error {}
const digest = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
function requireMatch(condition) {
  if (!condition) throw new ImageMismatch();
}
function blobPath(id) {
  requireMatch(/^sha256:[a-f0-9]{64}$/.test(id));
  return "blobs/sha256/" + id.slice(7);
}
const read = (path) =>
  execFileSync("tar", ["-xOf", archive, path], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });

try {
  if (!archive || !selected || !shape) throw new TypeError();
  const [platform, layers] = shape.split(" ");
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
} catch (error) {
  const { LC_ALL, LC_MESSAGES, LANG } = process.env;
  const english = /^en(?:$|[-_.@])/i.test(LC_ALL || LC_MESSAGES || LANG || "en");
  if (error instanceof ImageMismatch) {
    console.error("[IMAGE_MISMATCH]", english
      ? "Saved image differs from the verified platform image. Verify the platform and export it again."
      : "归档与已验证的镜像不匹配。请核对目标平台后重新导出。");
  } else {
    console.error("[IMAGE_ARCHIVE]", english
      ? "Cannot read the image archive. Check tar, the archive and the platform metadata."
      : "无法读取镜像归档。请检查 tar、归档完整性和平台元数据。");
  }
  process.exitCode = 1;
}
