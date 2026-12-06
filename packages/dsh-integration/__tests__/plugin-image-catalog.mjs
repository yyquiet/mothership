import assert from "node:assert/strict";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { builtinModules, createRequire, isBuiltin } from "node:module";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const installAnchor = "/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json";
const installed = createRequire(installAnchor);
const sorted = (values) => [...new Set(values)].sort();

/** Resolve a concrete public Node export from the actual package's resolution anchor. */
function resolveEntry(pkg, spec, requireMode) {
  const anchor = join(pkg.packageDir, "package.json");
  try {
    const path = requireMode
      ? createRequire(anchor).resolve(spec)
      : fileURLToPath(import.meta.resolve(spec, pathToFileURL(anchor)));
    if (!statSync(path).isFile() || relative(realpathSync(pkg.packageDir), realpathSync(path)).startsWith("..")) return;
    if ([".js", ".cjs", ".mjs", ".json", ".node"].includes(extname(path))) return path;
  } catch {
    /* The pinned Node resolver does not offer this condition or the artifact is absent. */
  }
}

/** The shipped frontend passes a static object to ModuleLoader. Read its public keys without executing the bundle. */
function staticModules(frontend) {
  const dir = join(frontend, "dist/assets");
  const index = readdirSync(dir).find((name) => /^index-.*\.js$/.test(name));
  const text = readFileSync(join(dir, index), "utf8");
  const fn = /\bstaticModules:([\w$]+)\(\)/.exec(text)?.[1];
  assert(fn && /^[\w]+$/.test(fn), "pinned frontend static module factory");
  const body = new RegExp("function " + fn + "\\(\\)\\{return\\{([^}]+)\\}\\}").exec(text)?.[1];
  assert(body, "pinned seed object");
  return sorted(
    body.split(",").map((pair) => {
      const [key, identifier] = pair.split(":");
      assert(key && identifier && /^[\w$]+$/.test(identifier), "static seed must point to an imported binding");
      return key.startsWith('"') ? JSON.parse(key) : key;
    }),
  );
}

/** Machine-reproducible metadata for a freshly booted managed web profile, independent of the control-plane runtime. */
export async function imageCatalog(home, boot, inventory) {
  const launcher = await import(pathToFileURL(installed.resolve("@deepseek-ai/dsh-app-boot")));
  const profile = launcher.loadProfile("dsh", "web", installAnchor, home);
  const resolution = await launcher.createRuntimeResolution({ installAnchor, home, profile });
  const peers = {},
    esm = [],
    cjs = [],
    patch = [];
  for (const pkg of resolution.entries) {
    assert(pkg.version, pkg.name + " lacks a concrete version");
    peers[pkg.name] = pkg.version;
    const manifest = JSON.parse(readFileSync(join(pkg.packageDir, "package.json"), "utf8"));
    const keys = Object.keys(manifest.exports ?? {}).filter((key) => key.startsWith("./") && !key.includes("*"));
    for (const key of [".", ...keys]) {
      const spec = pkg.name + key.slice(1);
      const path = resolveEntry(pkg, spec, false);
      if (path) {
        esm.push(spec);
        if ([".js", ".mjs", ".cjs"].includes(extname(path))) patch.push(spec);
      }
      if (resolveEntry(pkg, spec, true)) cjs.push(spec);
    }
  }
  // Record only profile row identity and effective enablement from the native Loader.
  const observed = new Map(inventory.entries.map((entry) => [entry.entryId, entry]));
  const profileRows = [];
  function visitRows(rows, parent) {
    for (const row of rows) {
      const entry = observed.get("include:" + row.id);
      if (row.group) {
        assert(
          row.disabled === undefined || typeof row.disabled === "boolean",
          "conditional group requires a native enablement observation",
        );
      } else {
        assert(entry && entry.moduleName === row.name, "missing profile inventory row " + row.id);
      }
      const enabled = entry ? entry.enabled : !row.disabled && (parent?.enabled ?? true);
      const fact = {
        id: row.id,
        name: row.name,
        enabled,
        ...(parent && { parent: parent.id }),
        ...(row.group && { group: true }),
      };
      profileRows.push(fact);
      if (row.group && Array.isArray(row.config)) visitRows(row.config, fact);
    }
  }
  visitRows(launcher.composeEntries(profile.layers.map((layer) => layer.patches)));
  assert.equal(new Set(profileRows.map((row) => row.id)).size, profileRows.length);
  const seeds = staticModules(dirname(installed.resolve("@deepseek-ai/dsh-web-frontend/package.json")));
  const nodeBuiltins = sorted(builtinModules.flatMap((n) => [n, "node:" + n]).filter(isBuiltin));
  assert(esm.includes("@deepseek-ai/dsh-sdk-app") && seeds.includes("react/jsx-runtime"));
  const graph = sorted(boot.entries.map((row) => row.id));
  assert(graph.includes("@deepseek-ai/dsh-client-ui-conversation"));
  // Each distinct public path is serialized once; the adapter projects the three native lookup sets.
  const lookup = new Map();
  for (const [kind, specs] of [
    ["import", esm],
    ["require", cjs],
    ["patch", patch],
  ])
    for (const spec of specs) {
      const kinds = lookup.get(spec) ?? new Set();
      kinds.add(kind);
      lookup.set(spec, kinds);
    }
  const groups = new Map();
  for (const [spec, kinds] of lookup) {
    const key = [...kinds].sort().join(" ");
    const names = groups.get(key) ?? [];
    names.push(spec);
    groups.set(key, names);
  }
  const hostEntries = Array.from(groups, ([key, names]) => ({ uses: key.split(" "), names: sorted(names) })).sort(
    (a, b) => a.uses.join().localeCompare(b.uses.join()),
  );
  return {
    profile: "web",
    nodeVersion: process.version,
    dshVersion: JSON.parse(readFileSync(installAnchor, "utf8")).version,
    hostPeers: Object.fromEntries(Object.entries(peers).sort(([a], [b]) => (a < b ? -1 : 1))),
    hostEntries,
    nodeBuiltins,
    profileRows,
    clientBootstrap: sorted(
      boot.batches.filter((batch) => batch.phase === "bootstrap").flatMap((batch) => batch.entries),
    ),
    clientGraph: graph,
    clientSeeds: seeds,
  };
}
