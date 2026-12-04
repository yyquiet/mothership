import { isBuiltin } from "node:module";
import { satisfies } from "semver";
import { exports as resolveExports } from "resolve.exports";
import type { PluginDependency } from "../../contracts";
import type { ArchiveIndex, InspectionOptions } from "./inspection-types";
import { reject } from "./inspection-types";
import { indexPackages, localFile, object, readJson, validVersion, type PackageInfo } from "./package-index";
import { createModuleCheck } from "./module-closure";
import { inspectPatch } from "./patch";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const kinds = new Set(["skill", "agent", "mcp", "knowledge"]);

function enterpriseDependencies(value: unknown): PluginDependency[] {
  if (value === undefined) return [];
  const extension = object(value);
  if (Object.keys(extension).some((k) => k !== "dependencies")) reject("manifest");
  const items = extension.dependencies ?? [];
  if (!Array.isArray(items)) reject("manifest");
  const seen = new Set<string>();
  return items.map((input) => {
    const item = object(input);
    const { kind, resourceId, versionId } = item;
    if (
      Object.keys(item).length !== 3 ||
      typeof kind !== "string" ||
      !kinds.has(kind) ||
      typeof resourceId !== "string" ||
      !uuid.test(resourceId) ||
      typeof versionId !== "string" ||
      !uuid.test(versionId) ||
      seen.has(resourceId.toLowerCase())
    )
      reject("manifest");
    seen.add(resourceId.toLowerCase());
    return {
      kind: kind as PluginDependency["kind"],
      resourceId: resourceId.toLowerCase(),
      versionId: versionId.toLowerCase(),
    };
  });
}

function optionalExport(pkg: PackageInfo, subpath: string) {
  if (!pkg.manifest.exports) return;
  try {
    return resolveExports({ ...pkg.manifest, name: pkg.name }, subpath)?.[0];
  } catch {
    return;
  }
}

/** Each explicitly exported file must be present. Patterns expose sets of files, resolved only on actual requests. */
function checkExports(files: ArchiveIndex, pkg: PackageInfo) {
  const pending = [pkg.manifest.exports];
  while (pending.length) {
    const target = pending.pop();
    if (target == null) continue;
    if (typeof target === "string") {
      if (
        !target.startsWith("./") ||
        target.split("/").some((part) => part === ".." || part === "node_modules") ||
        /[\\:%?#\x00-\x1f]/u.test(target)
      )
        reject("missing-entry");
      if (!target.includes("*")) localFile(files, pkg.root, target);
    } else {
      for (const value of Array.isArray(target) ? target : Object.values(object(target))) pending.push(value);
    }
  }
}

function displayFields(files: ArchiveIndex, pkg: PackageInfo) {
  const target =
    optionalExport(pkg, "./locale/en.json") ??
    (!pkg.manifest.exports && files.has("locale/en.json") ? "locale/en.json" : undefined);
  const meta = target ? object(readJson(files, localFile(files, "", target)).meta ?? {}) : {};
  const { title, description } = meta;
  const validText = (value: unknown): value is string => typeof value === "string" && !!value.trim();
  if ((title !== undefined && !validText(title)) || (description !== undefined && !validText(description)))
    reject("manifest");
  const icon = pkg.manifest.icon ?? optionalExport(pkg, "./icon");
  if (icon !== undefined) {
    const path = localFile(files, "", icon);
    if (!/\.(svg|png|jpe?g|webp)$/i.test(path) || files.get(path)!.bytes.length > 256 * 1024) reject("manifest");
  }
  return {
    name: title ?? pkg.name,
    description: description ?? (validText(pkg.manifest.description) ? pkg.manifest.description : ""),
  };
}

/** Validates native bundle declarations and reachable built code against an exact off-line host target. */
export function inspectManifest(files: ArchiveIndex, { dshVersion, compatibility }: InspectionOptions) {
  if (
    !validVersion(dshVersion) ||
    (compatibility &&
      (compatibility.dshVersion !== dshVersion ||
        Object.values(compatibility.hostPeers).some((value) => !validVersion(value))))
  )
    reject("dsh-version");
  const packages = indexPackages(files, compatibility);
  const root = packages.root;
  const manifest = root.manifest;
  const dshRange = object(manifest.engines ?? {}).dsh;
  if (typeof dshRange !== "string" || !dshRange.trim() || !satisfies(dshVersion, dshRange)) reject("dsh-version");
  const dsh = object(manifest.dsh),
    bundle = object(dsh.bundle);
  if (
    (dsh.manifestVersion !== undefined && dsh.manifestVersion !== 1) ||
    (bundle.platforms !== undefined && (!Array.isArray(bundle.platforms) || !bundle.platforms.includes("linux")))
  )
    reject("manifest");
  const check = createModuleCheck(files, packages);
  for (const pkg of packages.packages.values()) {
    checkExports(files, pkg);
    if (pkg.manifest.main !== undefined) check(localFile(files, pkg.root, pkg.manifest.main), false);
    const host = optionalExport(pkg, ".");
    if (host) check(localFile(files, pkg.root, host), false);
  }
  if (dsh.client !== undefined) {
    const client = object(dsh.client);
    if (client.platform !== "web") reject("manifest");
    for (const list of [client.inject, client.external]) {
      if (
        list !== undefined &&
        (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !compatibility?.clientModules.includes(x)))
      )
        reject("open-dependency");
    }
    check(packages.entry(root, root.name + "/client"), true);
  }
  const patches = Array.isArray(bundle.patch) ? bundle.patch : [bundle.patch];
  if (!patches.length) reject("manifest");
  for (const target of patches) {
    const path = localFile(files, "", target);
    inspectPatch(files, path, compatibility, (name) => {
      if (isBuiltin(name) || name.startsWith(".") || name.startsWith("/")) reject("open-dependency");
      const entry = packages.resolve("package.json", name, false);
      if (entry) check(entry, false);
    });
  }
  return {
    ...displayFields(files, root),
    packageName: root.name,
    packageVersion: root.version,
    dshRange,
    bundledDependencies: packages.bundledDependencies,
    dependencies: enterpriseDependencies(manifest.mothership),
  };
}
