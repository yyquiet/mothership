import { build } from "esbuild";
import { copyFile, cp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeStandaloneAssets } from "./standalone-assets.mjs";
import { buildClient, buildHost } from "./client.mjs";

const image = fileURLToPath(new URL("../", import.meta.url));
const extensionFiles = [
  "api.mjs", "gateway-default.mjs", "gateway-errors.mjs", "managed.mjs", "model-runtime.mjs", "persona.mjs",
  "resource-runtime.mjs", "runtime-credential.mjs", "runtime-sync.mjs", "scoped-resources.mjs",
];

/** Builds the Mothership plugins and their runtime closure against the selected native DSH tree. */
export async function buildManagedDirectory(output, installedModules) {
  const modules = resolve(installedModules);
  await build({
    absWorkingDir: modules,
    entryPoints: ["./@deepseek-ai/dsh-llm-pi-ai/src/config.ts"],
    bundle: true, platform: "node", packages: "external", format: "esm",
    outfile: join(output, "pi-ai-config.mjs"),
  });
  await Promise.all([
    ...extensionFiles.map(name => copyFile(join(image, name), join(output, name))),
    cp(join(image, "skills"), join(output, "skills"), { recursive: true }),
    buildManagedClients(output),
  ]);
}

/** The probe image runs exactly the same managed clients as the two release builders. */
export async function buildManagedClients(output) {
  await Promise.all([
    ...["resources", "plugins", "appearance", "workbench", "app-export"].map(name =>
      buildClient(new URL("../" + name + "/", import.meta.url), join(output, name))),
    buildHost(image, join(image, "plugin-check.mjs"), join(output, "plugin-check.mjs")),
  ]);
  await writeStandaloneAssets(join(output, "appearance"), join(output, "app-export/standalone.json"));
}
