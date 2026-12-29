import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkCatalog, implementation, localInjection, resolveTarget, targetDigest } from "../../build.mjs";
import injection from "../injection.json" with { type: "json" };

const [destination, installedModules] = process.argv.slice(2);
if (!destination || !installedModules)
  throw new Error("Usage: node packages/dsh-integration/image/build/local.mjs OUTPUT_DIRECTORY LAUNCHER_NODE_MODULES");
const output = resolve(destination);
await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(join(dirname(output), ".mothership-managed-"));

try {
  const target = resolveTarget();
  checkCatalog(target, join(target.directory, "plugin-image-catalog.json"));
  const { buildManagedDirectory } = await implementation(target);
  const manifest = await readFile(join(installedModules, "@deepseek-ai/dsh/package.json"), "utf8");
  if (JSON.parse(manifest).version !== target.version) throw Error("Launcher DSH version mismatch");
  await buildManagedDirectory(stage, installedModules);
  const definition = localInjection(stage, target);
  if (definition.entries.length !== injection.entries.length) throw Error("Missing managed Host");
  await writeFile(join(stage, "injection.json"), JSON.stringify({
    ...definition, targetDigest: targetDigest(target),
  }));

  await rename(stage, output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
