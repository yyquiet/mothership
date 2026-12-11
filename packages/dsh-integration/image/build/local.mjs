import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { buildManagedDirectory } from "./managed-directory.mjs";

const [destination, installedModules] = process.argv.slice(2);
if (!destination || !installedModules)
  throw new Error("Usage: node packages/dsh-integration/image/build/local.mjs OUTPUT_DIRECTORY LAUNCHER_NODE_MODULES");
const output = resolve(destination);
await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(join(dirname(output), ".mothership-managed-"));

try {
  await buildManagedDirectory(stage, installedModules);
  await rename(stage, output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
