import { createHash } from "node:crypto";
import { posix } from "node:path";
import { exports as resolveExports, imports as resolveImports } from "resolve.exports";
import { satisfies, valid, validRange } from "semver";
import { isSensitivePluginPath } from "./sensitive-path";
import { reject, type ArchiveIndex, type PluginCompatibility } from "./inspection-types";

type Data = Record<string, unknown>;
const packagePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const installHooks = new Set([
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
  "pnpm:devPreinstall",
  "dependencies",
]);

/** Requires a JSON object at a manifest field boundary. */
export function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) reject("manifest");
  return value as Data;
}

/** Reads a UTF-8 object document from the inspected archive. */
export function readJson(files: ArchiveIndex, path: string): Data {
  const file = files.get(path);
  if (!file) reject("missing-entry", path);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
  } catch {
    reject("manifest");
  }
  return object(value);
}

/** Checks native package names at both intent and manifest boundaries. */
export function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 214 &&
    packagePattern.test(value) &&
    !["node_modules", "favicon.ico"].includes(value)
  );
}

/** Package and concrete host versions must use SemVer without the npm v-prefix shortcut. */
export function validVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d/.test(value) && value === value.trim() && !!valid(value);
}

/** The manifest and declared runtime edges for a physical npm package in the archive. */
export interface PackageInfo {
  root: string;
  name: string;
  version: string;
  manifest: Data;
  dependencies: Map<string, string>;
  peers: Map<string, string>;
  optional: Set<string>;
}

/** Normalizes a declaration relative to its package, without consulting Node or the server filesystem. */
export function checkedPath(root: string, target: unknown) {
  if (
    typeof target !== "string" ||
    !target ||
    // oxlint-disable-next-line no-control-regex -- 拒绝模块路径中的 C0 控制字符。
    /[\\:%?#\x00-\x1f]/u.test(target) ||
    target.startsWith("/") ||
    target.split("/").some((p) => p === ".." || p === "node_modules")
  )
    reject("missing-entry");
  const path = posix.join(root, target);
  if (isSensitivePluginPath(path)) reject("missing-entry");
  return path;
}

export function localFile(files: ArchiveIndex, root: string, target: unknown) {
  const file = checkedPath(root, target);
  if (!files.has(file)) reject("missing-entry", file, { rule: "missing-file", file, reference: String(target) });
  return file;
}

function isDsh(name: string) {
  return name === "@deepseek-ai/dsh" || name.startsWith("@deepseek-ai/dsh-");
}

function dshPeerMatches(version: string, range: string) {
  return ["workspace:*", "workspace:^", "workspace:~"].includes(range) ||
    satisfies(version, range, { includePrerelease: true });
}

/** Mirror DSH app-boot precedence. The checked host version is metadata only. */
function inspectDshRange(pkg: PackageInfo, version: string) {
  const engines = pkg.manifest.engines === undefined ? {} : object(pkg.manifest.engines);
  if (Object.hasOwn(engines, "dsh")) {
    const range = engines.dsh;
    if (typeof range !== "string" || !range.trim() || !satisfies(version, range, { includePrerelease: true }))
      reject("dsh-version");
    return { dshRange: range };
  }
  for (const [name, range] of pkg.peers)
    if (isDsh(name) && !dshPeerMatches(version, range)) reject("dsh-version");
  return { dshRange: version, dshRangeInferred: true as const };
}

function ranges(manifest: Data, field: string) {
  const result = new Map<string, string>();
  for (const [name, range] of Object.entries(object(manifest[field] ?? {}))) {
    if (!validName(name) || typeof range !== "string" || !range.trim() || (!(field === "peerDependencies" && isDsh(name)) && !validRange(range)))
      reject("open-dependency", "package.json#" + field);
    result.set(name, range);
  }
  return result;
}

/** Returns a package root for each node_modules subtree, including scoped and recursively bundled dependencies. */
function packageRoot(file: string) {
  const segments = file.split("/");
  const i = segments.lastIndexOf("node_modules");
  if (i < 0) return "";
  const end = i + (segments[i + 1]?.startsWith("@") ? 3 : 2);
  if (segments.length <= end || !validName(segments.slice(i + 1, end).join("/"))) reject("open-dependency");
  return segments.slice(0, end).join("/");
}

function mainTarget(pkg: PackageInfo, specifier: string, requireMode: boolean) {
  const subpath = specifier.slice(pkg.name.length);
  if (pkg.manifest.exports !== undefined) {
    try {
      const match = resolveExports({ ...pkg.manifest, name: pkg.name }, subpath ? "." + subpath : ".", {
        require: requireMode,
      });
      if (match?.[0]) return match[0];
    } catch {
      /* Missing exports are rejected just like a missing file. */
    }
    return reject("missing-entry");
  }
  return subpath ? "." + subpath : (pkg.manifest.main ?? "index.js");
}

/** Models package-local Node lookup over the archive index and the explicitly verified image peers. */
export function indexPackages(files: ArchiveIndex, compatibility: PluginCompatibility, deferDependencyClosure = false) {
  const roots = new Map<string, string[]>();
  // Always inspect the root package, even if the tar contains no files at all.
  roots.set("", []);
  for (const file of files.keys()) {
    if (isSensitivePluginPath(file)) reject("sensitive-file");
    const root = packageRoot(file);
    const own = roots.get(root);
    if (own) own.push(file);
    else roots.set(root, [file]);
  }
  const packages = new Map<string, PackageInfo>();
  const bundledDependencies = [];
  for (const [root, paths] of roots) {
    const manifest = readJson(files, posix.join(root, "package.json"));
    const { name, version } = manifest;
    if (!validName(name) || !validVersion(version)) reject("manifest");
    if (compatibility.reservedPackages.includes(name) || (!root && (compatibility.reservedRoots?.includes(name) || Object.hasOwn(compatibility.hostPeers, name))))
      reject("reserved");
    if (root && root.split("node_modules/").at(-1) !== name) reject("open-dependency");
    if (Object.keys(object(manifest.scripts ?? {})).some((key) => installHooks.has(key)))
      reject("install-script", "package.json#scripts");
    const nativeBuildFile = posix.join(root, "binding.gyp");
    if (files.has(nativeBuildFile)) reject("install-script", nativeBuildFile);
    const optionalDependencies = ranges(manifest, "optionalDependencies");
    const dependencies = new Map([...ranges(manifest, "dependencies"), ...optionalDependencies]);
    const optional = new Set(optionalDependencies.keys());
    const meta = object(manifest.peerDependenciesMeta ?? {});
    const peers = ranges(manifest, "peerDependencies");
    for (const name of peers.keys()) {
      if (!dependencies.has(name) && Object.hasOwn(meta, name) && object(meta[name]).optional === true) optional.add(name);
    }
    const pkg = { root, name, version, manifest, dependencies, peers, optional };

    packages.set(root, pkg);
    if (root) {
      const members = paths.sort().map((path) => [posix.relative(root, path), files.get(path)!.sha256]);
      bundledDependencies.push({
        name,
        version,
        sha256: createHash("sha256").update(JSON.stringify(members)).digest("hex"),
        license: typeof manifest.license === "string" ? manifest.license : null,
      });
    }
  }
  function findLocal(pkg: PackageInfo, name: string) {
    let root = pkg.root;
    while (true) {
      const found = packages.get(posix.join(root, "node_modules", name));
      if (found) return found;
      if (!root) return;
      root = root.slice(0, root.lastIndexOf("node_modules/")).replace(/\/$/, "");
    }
  }
  const root = packages.get("")!;
  const versionInfo = inspectDshRange(root, compatibility.dshVersion);
  for (const pkg of packages.values()) {
    const plugin = !pkg.root || pkg.manifest.dsh !== undefined;
    if (pkg.root && plugin) inspectDshRange(pkg, compatibility.dshVersion);
    if (!pkg.root) {
      const bundled = pkg.manifest.bundleDependencies ?? pkg.manifest.bundledDependencies ?? [];
      const names = bundled === true ? [...pkg.dependencies.keys()] : bundled === false ? [] : bundled;
      const invalid = !Array.isArray(names) || names.some(name => typeof name !== "string" || !pkg.dependencies.has(name));
      const missing = Array.isArray(names) ? [...pkg.dependencies.keys()].find(name => !pkg.optional.has(name) && !names.includes(name)) : undefined;
      if (
        invalid || (!deferDependencyClosure && missing !== undefined)
      )
        reject("open-dependency", "package.json#bundleDependencies", {
          rule: invalid ? "invalid-bundled-declaration" : "unbundled-dependency", file: "package.json",
          reference: invalid && Array.isArray(names) ? names.find(name => typeof name === "string" && !pkg.dependencies.has(name)) : missing,
        });
    }
    // Composition source discovery cannot decide edges supplied by other selected sources. Publications never defer this.
    for (const [name, range] of deferDependencyClosure ? [] : pkg.dependencies) {
      const found = findLocal(pkg, name);
      if (!found && pkg.optional.has(name)) continue;
      if (!found || !satisfies(found.version, range))
        reject("open-dependency", posix.join(pkg.root, "node_modules", name, "package.json"), {
          rule: found ? "dependency-version" : "missing-dependency", file: posix.join(pkg.root, "package.json"), reference: name,
        });
    }
    for (const [name, range] of deferDependencyClosure ? [] : pkg.peers) {
      const host = Object.hasOwn(compatibility.hostPeers, name) ? compatibility.hostPeers[name] : undefined;
      const actual = findLocal(pkg, name)?.version ?? host;
      if (!actual && pkg.optional.has(name)) continue;
      const matches = isDsh(name)
        ? (plugin || dshPeerMatches(compatibility.dshVersion, range))
        : actual && satisfies(actual, range);
      if (!validVersion(actual) || !matches)
        reject("open-dependency", "package.json#peerDependencies", { rule: validVersion(actual) ? "dependency-version" : "host-module-unavailable", file: posix.join(pkg.root, "package.json"), reference: name });
    }
  }
  function entry(pkg: PackageInfo, specifier: string, requireMode = false) {
    return localFile(files, pkg.root, mainTarget(pkg, specifier, requireMode));
  }
  const builtins = new Set(compatibility.nodeBuiltins);
  const imports = new Set(compatibility.hostImports),
    requires = new Set(compatibility.hostRequires);
  function resolve(from: string, ref: string, requireMode = false): string | undefined {
    const pkg = packages.get(packageRoot(from))!;
    if (ref.startsWith("#")) {
      let target;
      try {
        target = resolveImports({ ...pkg.manifest, name: pkg.name }, ref, { require: requireMode })?.[0];
      } catch {
        reject("open-dependency");
      }
      if (!target || target.startsWith("#")) reject("open-dependency");
      if (target.startsWith("./")) return localFile(files, pkg.root, target);
      ref = target;
    }
    // oxlint-disable-next-line no-control-regex -- 拒绝依赖引用中的 C0 控制字符。
    if (/[\\%?#\x00-\x1f]/u.test(ref)) reject("open-dependency");
    if (ref.startsWith("./") || ref.startsWith("../")) {
      const path = posix.join(posix.dirname(from), ref);
      if (path === ".." || path.startsWith("../") || packageRoot(path) !== pkg.root) reject("missing-entry");
      if (files.has(path)) return path;
      if (requireMode) {
        const resolved = [".js", ".json", "/index.js", "/index.json"]
          .map((suffix) => path + suffix)
          .find((option) => files.has(option));
        if (resolved) return resolved;
      }
      reject("missing-entry", path, { rule: "missing-file", file: from, reference: ref });
    }
    if (builtins.has(ref)) return;
    const parts = ref.split("/");
    const name = parts.slice(0, ref.startsWith("@") ? 2 : 1).join("/");
    if (!validName(name) || parts.some((part) => !part || part === "." || part === "..")) reject("open-dependency");
    if (name === pkg.name) return entry(pkg, ref, requireMode);
    if (!pkg.dependencies.has(name) && !pkg.peers.has(name))
      reject("open-dependency", from, { rule: "undeclared-dependency", file: from, reference: ref });
    const found = findLocal(pkg, name);
    if (found) return entry(found, ref, requireMode);
    if (!pkg.peers.has(name) || !(requireMode ? requires : imports).has(ref))
      reject("open-dependency", from, { rule: "host-module-unavailable", file: from, reference: ref });
  }
  const nativePatch = new Set(compatibility.patchModules);
  function patchEntry(ref: string) {
    const name = ref
      .split("/")
      .slice(0, ref.startsWith("@") ? 2 : 1)
      .join("/");
    // Native profile packages take precedence over an image fallback. Inspect both faces of any local mount.
    if (name !== root.name && !findLocal(root, name) && nativePatch.has(ref)) return;
    if (ref.startsWith(".") || ref.startsWith("/") || ref.includes(":")) reject("open-dependency");
    const path = resolve("package.json", ref);
    if (!path) reject("open-dependency");
    return { path, owner: packages.get(packageRoot(path))! };
  }
  function missingOptional(from: string, ref: string) {
    const pkg = packages.get(packageRoot(from))!;
    const parts = ref.split("/");
    const name = parts.slice(0, ref.startsWith("@") ? 2 : 1).join("/");
    return pkg.optional.has(name) && !parts.some(part => !part || part === "." || part === ".." || /[\\%?#:]/.test(part)) &&
      !findLocal(pkg, name) && !(pkg.peers.has(name) && Object.hasOwn(compatibility.hostPeers, name));
  }
  return { root, packages, versionInfo, bundledDependencies, resolve, patchEntry, missingOptional };
}
