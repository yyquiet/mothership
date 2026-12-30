// Public, build-time only. A target never inherits files from another version.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import injection from "./image/injection.json" with { type: "json" };

const root = dirname(fileURLToPath(import.meta.url));
const versions = join(root, "versions");
const exact = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const read = path => readFileSync(path, "utf8");

/** Only reviewed target directories are selectable. Explicit invalid selections never fall back. */
export function resolveTarget(request = process.env.DSH_VERSION, base = versions) {
  const supported = readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && exact.test(entry.name)).map(entry => entry.name);
  const recommended = read(join(base, "default")).trim();
  const version = request || recommended;
  if (!supported.includes(recommended) || !supported.includes(version)) throw Error("Unsupported DSH target");
  const directory = join(base, version);
  const config = JSON.parse(read(join(directory, "config.json")));
  if (![config.node, config.localNode, config.pnpm].every(value => typeof value === "string" && exact.test(value)) ||
      typeof config.entry !== "string" || !/^[a-z0-9-]+\.mjs$/.test(config.entry) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(config.before)) throw Error("Invalid DSH build configuration");
  return { ...config, version, directory };
}

/** Resolve the build entry directly, even for an entirely independent integration. */
export async function implementation(target, modules = join(root, "image/build")) {
  const entry = await import(pathToFileURL(join(modules, target.entry)).href);
  if (typeof entry.buildManagedDirectory !== "function" || typeof entry.buildManagedClients !== "function")
    throw Error("Incomplete DSH implementation");
  return entry;
}

export function lockedDependencies(target, kind) {
  const text = read(join(target.directory, kind + "-lock.json"));
  const packages = JSON.parse(text).packages;
  const dependencies = packages[""].dependencies;
  for (const [name, version] of [["@deepseek-ai/dsh", target.version], ["pnpm", target.pnpm]]) {
    if (dependencies[name] !== version || packages["node_modules/" + name]?.version !== version)
      throw Error("DSH target and lockfile disagree");
  }
  return { text, dependencies };
}

export const catalogFile = join(root, "dist", "plugin-image-catalog.json");

/** Validate the native Web probe, including the clients added by the managed overlay. */
export function validateCatalog(target, catalog) {
  const strings = values => Array.isArray(values) && values.length > 0 && values.every(v => typeof v === "string" && v);
  const { hostPeers, hostEntries, profileRows, nodeBuiltins, clientSeeds, clientGraph, clientBootstrap } = catalog;
  const sdk = "@deepseek-ai/dsh-sdk-app";
  if (catalog.profile !== "web" || catalog.dshVersion !== target.version || catalog.nodeVersion !== "v" + target.node ||
      !hostPeers?.[sdk] || !Object.values(hostPeers).every(v => typeof v === "string" && exact.test(v)) ||
      !Array.isArray(hostEntries) || !hostEntries.every(g => strings(g.names) && strings(g.uses) &&
        g.uses.every(use => ["import", "require", "patch"].includes(use))) ||
      !hostEntries.some(g => g.uses.includes("import") && g.names.includes(sdk)) ||
      !Array.isArray(profileRows) || !profileRows.length || !profileRows.every(r =>
        strings([r.id, r.name]) && typeof r.enabled === "boolean") ||
      ![nodeBuiltins, clientSeeds, clientGraph, clientBootstrap].every(strings) ||
      !clientSeeds.includes("react/jsx-runtime") || !clientGraph.includes("@deepseek-ai/dsh-client-ui-conversation") ||
      injection.entries.some(r => r.when === "appearance" && r.client && !clientGraph.includes(r.client)))
    throw Error("[STACK_DSH_VERIFY_FAILED] Invalid native DSH Web catalog or target mismatch.");
  return catalog;
}

export function checkCatalog(target, file = catalogFile) {
  return validateCatalog(target, JSON.parse(read(file)));
}

/** The same plugin must work on every launcher. Preserve native names for collision checks only. */
export function portableCatalog(target, catalog) {
  const { packages } = JSON.parse(lockedDependencies(target, "launcher").text);
  const platform = new Set(Object.entries(packages).filter(([, pkg]) => pkg.os || pkg.cpu || pkg.libc)
    .map(([path]) => path.split("node_modules/").at(-1)));
  const portable = ref => !platform.has(ref.split("/").slice(0, ref.startsWith("@") ? 2 : 1).join("/"));
  return {
    ...catalog,
    platformPackages: [...platform].sort(),
    hostPeers: Object.fromEntries(Object.entries(catalog.hostPeers).filter(([name]) => portable(name))),
    hostEntries: catalog.hostEntries.map(g => ({ ...g, names: g.names.filter(portable) })).filter(g => g.names.length),
  };
}

export function targetDigest(target) {
  const digest = createHash("sha256").update(target.version);
  for (const name of ["config.json", "launcher-lock.json", "standalone-lock.json"])
    digest.update(read(join(target.directory, name)));
  return digest.update(JSON.stringify(injection)).digest("hex");
}

/** Bind the full observed catalog to this server independently of the platform-neutral release inputs. */
export function serverTarget(target, file = catalogFile) {
  const catalog = checkCatalog(target, file);
  const catalogDigest = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
  return { version: target.version, digest: targetDigest(target), catalogDigest };
}

/** Only the selected local entries and readiness markers go into the signed runtime. */
export function localInjection(directory, target) {
  const entries = injection.entries.filter(row => statSync(join(directory, row.path), { throwIfNoEntry: false })?.isFile())
    .sort((a, b) => a.localOrder - b.localOrder)
    .map(({ id, path, config, marker, client }) => ({ id, path, config, marker: marker ?? client }));
  return { dshVersion: target.version, entries, disabledNativeIds: injection.disabledNativeIds };
}
