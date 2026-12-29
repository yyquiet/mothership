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

/** The checker's input is generated in Docker and reviewed separately from the installation input. */
export function checkCatalog(target, file = join(root, "plugin-image-catalog.json")) {
  const text = read(file);
  const catalog = JSON.parse(text);
  if (text !== read(join(target.directory, "plugin-image-catalog.json")) ||
      catalog.dshVersion !== target.version || catalog.nodeVersion !== "v" + target.node)
    throw Error("DSH target and capability catalog disagree");
  return catalog;
}

export function targetDigest(target) {
  const digest = createHash("sha256").update(target.version);
  for (const name of ["config.json", "launcher-lock.json", "standalone-lock.json", "plugin-image-catalog.json"])
    digest.update(read(join(target.directory, name)));
  return digest.update(JSON.stringify(injection)).digest("hex");
}

/** Only the selected local entries and readiness markers go into the signed runtime. */
export function localInjection(directory, target) {
  const entries = injection.entries.filter(row => statSync(join(directory, row.path), { throwIfNoEntry: false })?.isFile())
    .sort((a, b) => a.localOrder - b.localOrder)
    .map(({ id, path, config, marker, client }) => ({ id, path, config, marker: marker ?? client }));
  return { dshVersion: target.version, entries, disabledNativeIds: injection.disabledNativeIds };
}
