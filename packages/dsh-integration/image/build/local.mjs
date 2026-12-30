import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkServerCatalog, implementation, localInjection, resolveTarget } from "../../build.mjs";
import injection from "../injection.json" with { type: "json" };

const [destination, installedModules] = process.argv.slice(2);
const file = process.env.DSH_BUILD_CATALOG;
if (!destination || !installedModules || !file) {
  console.error("[STACK_DSH_SERVER_MISMATCH] Set DSH_BUILD_CATALOG to the server export and pass OUTPUT_DIRECTORY LAUNCHER_NODE_MODULES.");
  process.exit(1);
}

async function buildLocal() {
  const output = resolve(destination);
  await mkdir(dirname(output), { recursive: true });
  const stage = await mkdtemp(join(dirname(output), ".mothership-managed-"));
  try {
    const target = resolveTarget();
    // Freeze the input before verification so every Host embeds the same checked bytes.
    const snapshot = join(stage, "plugin-image-catalog.json");
    await copyFile(file, snapshot);
    const record = checkServerCatalog(target, snapshot, join(dirname(file), "dsh-target.json"));
    process.env.DSH_BUILD_CATALOG = snapshot;
    const { buildManagedDirectory } = await implementation(target);
    const manifest = await readFile(join(installedModules, "@deepseek-ai/dsh/package.json"), "utf8");
    if (JSON.parse(manifest).version !== target.version) throw Error("Launcher DSH version mismatch");
    await buildManagedDirectory(stage, installedModules);
    await rm(snapshot);
    const definition = localInjection(stage, target);
    if (definition.entries.length !== injection.entries.length) throw Error("Missing managed Host");
    await writeFile(join(stage, "injection.json"), JSON.stringify({
      ...definition, targetDigest: record.digest, catalogDigest: record.catalogDigest,
    }));
    await rename(stage, output);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

try {
  await buildLocal();
} catch {
  console.error("[STACK_DSH_VERIFY_FAILED] Cannot build the local runtime. Check the server export, launcher dependencies and output directory.");
  process.exitCode = 1;
}
