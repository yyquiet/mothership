import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bundledManifest = {
  entries: [
    { id: "mothership-appearance", path: "appearance/host.mjs", when: "appearance", config: "none" },
    { id: "mothership-workbench", path: "workbench/host.mjs", when: "appearance", config: "consoleOrigin" },
    { id: "mothership-managed-resources", path: "runtime-sync.mjs", when: "resources", config: "runtimeRoot" },
    { id: "mothership-resource-viewer", path: "resources/host.mjs", when: "resources", config: "none" },
    { id: "mothership-plugin-market", path: "plugins/host.mjs", when: "resources", config: "none" },
    { id: "mothership-app-export", path: "app-export/host.mjs", when: "resources", config: "none" },
  ],
  disabledNativeIds: ["ui-settings-account", "ui-account-notifications"],
};

/** Produces the process-specific DSH patch from a verified release manifest. */
export async function prepareManagedOverlay({ origin, credential, consoleUrl, appearance, bundle, manifest, scratch }) {
  const resources = Boolean(origin || credential);
  if (resources && (!origin || !credential)) throw new Error("Incomplete Mothership runtime configuration");
  let consoleOrigin;
  if (appearance && consoleUrl) {
    const url = URL.parse(consoleUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Invalid Mothership console URL");
    consoleOrigin = url.origin;
  }
  const { entries, disabledNativeIds } = manifest ?? bundledManifest;
  const root = await mkdtemp(join(scratch ?? tmpdir(), "mothership-dsh-"));
  const overlay = join(root, "managed.patch.yml");
  const enabled = { appearance, resources };
  const configurations = { consoleOrigin: consoleOrigin ? { consoleUrl: consoleOrigin } : {}, runtimeRoot: { root } };
  try {
    await mkdir(join(root, "skills"));
    await writeFile(overlay, JSON.stringify([
      { insert: entries.filter(entry => enabled[entry.when]).map(({ id, path, config }) => ({
        id, name: join(bundle ?? "/opt/mothership", path),
        ...(config === "none" ? {} : { config: configurations[config] }),
      })) },
      // Platform identity owns these workspaces. Native Settings retains its fallback launcher.
      ...disabledNativeIds.map(id => ({ id, disabled: true })),
    ]), { mode: 0o400 });
    return {
      root, overlay,
      status: resources ? join(root, "status.json") : undefined,
      markers: entries.filter(entry => enabled[entry.when]).map(entry => ({
        "mothership-appearance": "__MOTHERSHIP_APPEARANCE__",
        "mothership-workbench": "__MOTHERSHIP_WORKBENCH__",
        "mothership-app-export": "@mothership/dsh-app-export",
      })[entry.id]).filter(Boolean),
    };
  } catch (error) {
    await discardManagedOverlay(root);
    throw error;
  }
}

/** Removes transient inputs after their DSH process has exited. */
export async function discardManagedOverlay(root) {
  await rm(root, { recursive: true, force: true });
}
