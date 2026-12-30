import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkCatalog, implementation, localInjection, resolveTarget, targetDigest } from "../../build.mjs";
import { generateCatalog } from "./generate-catalog.mjs";
import injection from "../injection.json" with { type: "json" };

const [destination, installedModules] = process.argv.slice(2);
if (!destination || !installedModules)
  throw new Error("Usage: node packages/dsh-integration/image/build/local.mjs OUTPUT_DIRECTORY LAUNCHER_NODE_MODULES");
const output = resolve(destination);
await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(join(dirname(output), ".mothership-managed-"));

try {
  const target = resolveTarget();
  const generate = !process.env.DSH_BUILD_CATALOG;
  if (generate) process.env.DSH_BUILD_CATALOG = generateCatalog(target, stage);
  checkCatalog(target, process.env.DSH_BUILD_CATALOG);
  const { buildManagedDirectory } = await implementation(target);
  const manifest = await readFile(join(installedModules, "@deepseek-ai/dsh/package.json"), "utf8");
  if (JSON.parse(manifest).version !== target.version) throw Error("Launcher DSH version mismatch");
  await buildManagedDirectory(stage, installedModules);
  // Only the portable projection belongs in the signed runtime.
  if (generate) await rm(process.env.DSH_BUILD_CATALOG);
  const definition = localInjection(stage, target);
  if (definition.entries.length !== injection.entries.length) throw Error("Missing managed Host");
  await writeFile(join(stage, "injection.json"), JSON.stringify({
    ...definition, targetDigest: targetDigest(target),
  }));

  await rename(stage, output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
