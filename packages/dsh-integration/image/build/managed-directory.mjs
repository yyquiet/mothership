import { build } from "esbuild";
import { execFile } from "node:child_process";
import { copyFile, cp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildClient } from "./client.mjs";

const image = fileURLToPath(new URL("../", import.meta.url));
const extensionFiles = [
  "api.mjs", "gateway-default.mjs", "gateway-errors.mjs", "managed.mjs", "model-runtime.mjs", "persona.mjs",
  "resource-runtime.mjs", "runtime-credential.mjs", "runtime-sync.mjs", "scoped-resources.mjs",
];

/** Builds the Mothership plugins and their runtime closure against the selected native DSH tree. */
export async function buildManagedDirectory(output, installedModules, { cloud = false } = {}) {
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
    ...["resources", "plugins"].map(name =>
      buildClient(new URL("../" + name + "/", import.meta.url), join(output, name))),
    cloud
      ? promisify(execFile)(process.execPath, [join(image, "appearance/build.mjs"), join(output, "appearance")], { cwd: image })
      : buildClient(new URL("../appearance/", import.meta.url), join(output, "appearance")),
  ]);
}
