import { createHash } from "node:crypto";
import injection from "./image/injection.json";
import image from "./catalog-source.mjs";

// Generated inside the pinned image by runtime-plugin-manager.mjs --catalog (see README).
const entries = (use: string) =>
  Object.freeze(image.hostEntries.filter((group) => group.uses.includes(use)).flatMap((group) => group.names));
const reservedPackages = Object.keys(image.hostPeers).filter((name) => name.startsWith("@deepseek-ai/"));

/** Match the selected server build record before serving a new local release. */
export function pluginCatalogDigest() {
  return createHash("sha256").update(JSON.stringify(image)).digest("hex");
}

/** Published capabilities of the exact Node/DSH web image recorded by the native compatibility probe. */
export const pluginCompatibility = Object.freeze({
  dshVersion: image.dshVersion,
  hostPeers: Object.freeze(image.hostPeers),
  hostImports: entries("import"),
  hostRequires: entries("require"),
  patchModules: entries("patch"),
  nodeBuiltins: Object.freeze(image.nodeBuiltins),
  clientBootstrap: Object.freeze(image.clientBootstrap),
  // rc.5 web loads the browse Client through the auto picker Host.
  clientProviders: Object.freeze({ "@deepseek-ai/dsh-client-ui-directory-picker-browse": "@deepseek-ai/dsh-host-directory-picker-auto" }),
  clientGraph: Object.freeze(image.clientGraph),
  clientSeeds: Object.freeze(image.clientSeeds),
  profileRows: Object.freeze(image.profileRows.map((row) => Object.freeze(row))),
  reservedPackages: Object.freeze([...reservedPackages, ...injection.entries.flatMap(row => row.client ?? [])]),
  reservedRows: Object.freeze([
    ...injection.entries.map(row => row.id),
    "plugin-manager",
    "tool-plugin-manager",
    "ui-plugin-manager",
    "plugin-inventory",
    "ui-settings-plugin-inventory",
  ]),
});
