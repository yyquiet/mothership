import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { PluginCompositionSource } from "../../contracts";
import type { ArchiveIndex } from "./inspection-types";
import { reject } from "./inspection-types";
import { object, validName, validVersion, type PackageInfo } from "./package-index";

/** Local IDs remain hints; the Host independently reopens them beneath its pinned workbench directories. */
export function validCompositionProjectId(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 300) return false;
  if (value === "workspace") return true;
  if (/^directory\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) return true;
  if (value.startsWith("installed/")) return validName(value.slice(10));
  const part = value.startsWith("workspace/") ? value.slice(10) : "";
  // oxlint-disable-next-line no-control-regex -- 组成项目的路径段不允许控制字符。
  return !!part && part.length <= 255 && !part.startsWith(".") && part !== "node_modules" && !/[\\/:\x00-\x1f\x7f]/.test(part);
}

/** Own files exclude nested packages so relocation/hoisting does not change a package's content fingerprint. */
export function ownPackageFiles(files: ArchiveIndex, root: string) {
  return [...files].filter(([path]) => {
    const relative = posix.relative(root || ".", path);
    return relative !== ".." && !relative.startsWith("../") && !relative.split("/").includes("node_modules");
  }).map(([path, file]) => [posix.relative(root || ".", path), file] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** Same byte fingerprint as the inspector's bundled package records. */
export function packageFingerprint(files: ArchiveIndex, root: string) {
  return createHash("sha256").update(JSON.stringify(ownPackageFiles(files, root).map(([path, file]) => [path, file.sha256]))).digest("hex");
}

/** Reads only bounded recipe hints that refer to frozen package bytes and declared entry IDs. */
export function compositionMetadata(value: unknown, files: ArchiveIndex, packages: Map<string, PackageInfo>, entryIds: Set<string>, complete = true) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 32) reject("manifest");
  const projects = new Set<string>(), selected = new Set<string>();
  const recipe = value.map(input => {
    const row = object(input);
    if (Object.keys(row).sort().join(",") !== "entryIds,packageName,packageVersion,projectId,sha256" ||
      !validCompositionProjectId(row.projectId) || projects.has(row.projectId) || !validName(row.packageName) ||
      !validVersion(row.packageVersion) || typeof row.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.sha256) ||
      !Array.isArray(row.entryIds) || row.entryIds.length > 5000) reject("manifest");
    const pkg = packages.get("node_modules/" + row.packageName);
    if (!pkg || pkg.version !== row.packageVersion || packageFingerprint(files, pkg.root) !== row.sha256) reject("manifest");
    for (const id of row.entryIds) {
      if (typeof id !== "string" || !entryIds.has(id) || selected.has(id)) reject("manifest");
      selected.add(id);
    }
    projects.add(row.projectId);
    return row as PluginCompositionSource;
  });
  // Recipe hints may outlive manual Bundle edits. Keep the actual content and require fresh source selection.
  return complete && selected.size === entryIds.size ? recipe : undefined;
}
