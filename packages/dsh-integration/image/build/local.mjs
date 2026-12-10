import { build } from "esbuild";
import { copyFile, cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildClient } from "./client.mjs";

const [destination, installedModules] = process.argv.slice(2);
if (!destination || !installedModules)
  throw new Error("Usage: node packages/dsh-integration/image/build/local.mjs OUTPUT_DIRECTORY LAUNCHER_NODE_MODULES");
const output = resolve(destination);
const image = fileURLToPath(new URL("../", import.meta.url));
await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(join(dirname(output), ".mothership-managed-"));

try {
  // DSH runtime imports are resolved by the launcher's locked dependency tree. Build
  // the shipped profile resolver against that tree, as the cloud image does.
  await build({
    entryPoints: [resolve(installedModules, "@deepseek-ai/dsh-llm-pi-ai/src/config.ts")],
    bundle: true, platform: "node", packages: "external", format: "esm",
    outfile: join(stage, "pi-ai-config.mjs"),
  });
  await Promise.all([
    ...["gateway-default.mjs", "gateway-errors.mjs", "managed.mjs", "model-runtime.mjs", "persona.mjs",
      "resource-runtime.mjs", "runtime-credential.mjs", "runtime-sync.mjs", "scoped-resources.mjs"]
      .map(name => copyFile(join(image, name), join(stage, name))),
    cp(join(image, "skills"), join(stage, "skills"), { recursive: true }),
    ...["appearance", "resources", "plugins"].map(name =>
      buildClient(new URL("../" + name + "/", import.meta.url), join(stage, name))),
  ]);
  await rename(stage, output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
