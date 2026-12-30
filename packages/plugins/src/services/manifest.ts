import { posix } from "node:path";
import { inspectClients } from "./client-modules";
import { InspectionWarnings } from "./inspection-warnings";
import { exports as resolveExports } from "resolve.exports";
import type { PluginDefinition, PluginDependency } from "../../contracts";
import type { ArchiveIndex, InspectionOptions } from "./inspection-types";
import { PluginInspectionError, reject } from "./inspection-types";
import { indexPackages, checkedPath, localFile, object, readJson, validVersion, type PackageInfo } from "./package-index";
import { createModuleCheck } from "./module-closure";
import { inspectPatch, PatchRows } from "./patch";
import { compositionMetadata } from "./composition-metadata";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const kinds = new Set(["skill", "agent", "mcp", "knowledge"]);

/** Validates fixed references without granting access; reused while aggregating selected source manifests. */
export function enterpriseDependencies(value: unknown): PluginDependency[] {
  if (value === undefined) return [];
  const extension = object(value);
  if (Object.keys(extension).some((k) => k !== "dependencies" && k !== "composition")) reject("manifest");
  const items = extension.dependencies === undefined ? [] : extension.dependencies;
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

/** Required runtime targets are additionally resolved by the Host, Client and patch walkers. */
function checkExports(files: ArchiveIndex, pkg: PackageInfo, warnings: InspectionWarnings) {
  const pending = [{ value: pkg.manifest.exports, key: ".", types: false }];
  while (pending.length) {
    const { value, key, types } = pending.pop()!;
    if (value == null) continue;
    if (typeof value !== "string") {
      for (const [condition, child] of Object.entries(Array.isArray(value) ? value : object(value))) {
        pending.push({ value: child, key: condition.startsWith(".") ? condition : key, types: types || condition === "types" });
      }
      continue;
    }
    if (!value.startsWith("./")) reject("missing-entry");
    const path = checkedPath(pkg.root, value);
    if (value.includes("*") || files.has(path)) continue;
    if (types && /\.d\.[cm]?ts$/i.test(value)) continue;
    if (key === ".") localFile(files, pkg.root, value);
    warnings.add(key === "./icon" ? "invalidIcon" : "missingExport", path);
  }
}

// Resolve the built-in DSH locales through package exports, including remapped wildcard paths.
const languages = ["en", "zh", "ja", "es", "fr", "de", "ru", "pt"];

function displayFields(files: ArchiveIndex, pkg: PackageInfo, warnings: InspectionWarnings) {
  const localized: NonNullable<PluginDefinition["localized"]> = {};
  const validText = (value: unknown): value is string => typeof value === "string" && !!value.trim() && !/[\0\uD800-\uDFFF]/u.test(value);
  for (const language of languages) {
    const path = "locale/" + language + ".json";
    const target = pkg.manifest.exports ? optionalExport(pkg, "./" + path) : path;
    // Explicit targets were checked above. Wildcards may match languages the package does not ship.
    if (!target) continue;
    const file = checkedPath(pkg.root, target);
    if (!files.has(file)) continue;
    let meta;
    try {
      const locale = readJson(files, file);
      meta = locale.meta === undefined ? {} : object(locale.meta);
    } catch (error) {
      if (!(error instanceof PluginInspectionError) || error.code !== "manifest") throw error;
      warnings.add("invalidLocale", file);
      continue;
    }
    const { title, description } = meta;
    const validTitle = validText(title), validDescription = validText(description);
    if ((title !== undefined && !validTitle) || (description !== undefined && !validDescription))
      warnings.add("invalidLocale", file);
    if (validTitle || validDescription)
      localized[language] = { ...(validTitle ? { title } : {}), ...(validDescription ? { description } : {}) };
  }
  const icon = pkg.manifest.icon ?? optionalExport(pkg, "./icon");
  if (icon !== undefined) {
    if (typeof icon !== "string" || !icon) warnings.add("invalidIcon", posix.join(pkg.root, "package.json"));
    else {
      const path = checkedPath(pkg.root, icon);
      const file = files.get(path);
      if (!file || !/\.(svg|png|jpe?g|webp)$/i.test(path) || file.bytes.length > 256 * 1024)
        warnings.add("invalidIcon", path);
    }
  }
  return {
    // Keep the original fields stable for workbench previews and older clients.
    name: localized.en?.title ?? pkg.name,
    ...(Object.keys(localized).length ? { localized } : {}),
    description: localized.en?.description ?? (validText(pkg.manifest.description) ? pkg.manifest.description : ""),
  };
}

/** Validates native bundle declarations and reachable built code against an exact off-line host target. */
export function inspectManifest(files: ArchiveIndex, { dshVersion, compatibility }: InspectionOptions, applicationRows?: PatchRows) {
  if (!validVersion(dshVersion) || Object.values(compatibility.hostPeers).some((value) => !validVersion(value)))
    reject("dsh-version");
  const packages = indexPackages(files, compatibility);
  const root = packages.root;
  const manifest = root.manifest;
  const warnings = new InspectionWarnings();
  const dsh = object(manifest.dsh),
    bundle = object(dsh.bundle);
  if (
    (dsh.manifestVersion !== undefined && dsh.manifestVersion !== 1) ||
    (bundle.platforms !== undefined && (!Array.isArray(bundle.platforms) || !bundle.platforms.includes("linux")))
  )
    reject("manifest");
  const check = createModuleCheck(files, packages, warnings);
  for (const pkg of packages.packages.values()) {
    checkExports(files, pkg, warnings);
    if (pkg.root && pkg.manifest.dsh !== undefined) displayFields(files, pkg, warnings);
    if (pkg.manifest.main !== undefined) check(localFile(files, pkg.root, pkg.manifest.main));
    const host = optionalExport(pkg, ".");
    if (host) check(localFile(files, pkg.root, host));
  }
  const mounted = new Set<PackageInfo>();
  const entries = new Map<string, { path: string; owner: PackageInfo }>();
  const rows = new PatchRows(compatibility);
  const patches = Array.isArray(bundle.patch) ? bundle.patch : [bundle.patch];
  if (!patches.length) reject("manifest");
  for (const target of patches) {
    const path = localFile(files, "", target);
    // Share ordered operations across Bundles. Duplicate inserts are invalid, guarded overrides remain valid.
    if (applicationRows) inspectPatch(files, path, compatibility, applicationRows, () => {});
    inspectPatch(files, path, compatibility, rows, (name, diagnostic) => {
      let local;
      try { local = packages.patchEntry(name); }
      catch (error) {
        if (error instanceof PluginInspectionError && error.code === "open-dependency" && !error.diagnostic)
          reject(error.code, path, diagnostic());
        throw error;
      }
      if (!local) return;
      entries.set(name, local);
      check(local.path);
      // The native Client graph only derives package metadata for exact package-root Loader names.
      if (name === local.owner.name) mounted.add(local.owner);
    });
  }
  inspectClients(files, root, mounted, rows.activeNames(), compatibility, warnings);
  const components = rows.components();
  return {
    ...displayFields(files, root, warnings),
    ...warnings.fields(),
    packageName: root.name,
    packageVersion: root.version,
    ...packages.versionInfo,
    bundledDependencies: packages.bundledDependencies,
    dependencies: enterpriseDependencies(manifest.mothership),
    components: {
      complete: rows.complete,
      items: components.map((row) => {
        const local = entries.get(row.moduleName);
        return { ...row, name: row.moduleName, packageName: local?.owner.name ?? null,
          packageVersion: local?.owner.version ?? null, entryFile: local?.path ?? null };
      }),
    },
    ...(object(manifest.mothership ?? {}).composition !== undefined ? { composition: compositionMetadata(
      object(manifest.mothership).composition, files, packages.packages, new Set(components.flatMap(row => row.id ? [row.id] : [])), rows.complete,
    ) } : {}),
  };
}
