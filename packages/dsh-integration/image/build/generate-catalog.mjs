import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { catalogFile, checkCatalog, resolveTarget } from "../../build.mjs";

/** Export only the Web probe result. Docker caches the installed native tree. */
export function generateCatalog(target, directory) {
  mkdirSync(directory, { recursive: true });
  const scratch = mkdtempSync(join(directory, ".catalog-"));
  try {
    execFileSync("docker", ["build", "--build-arg", "DSH_VERSION=" + target.version,
      "--target", "catalog-output", "--output", "type=local,dest=" + scratch, "."],
      { cwd: fileURLToPath(new URL("../../../../", import.meta.url)), stdio: "ignore" });
    const file = join(scratch, "plugin-image-catalog.json");
    checkCatalog(target, file);
    const output = join(directory, "plugin-image-catalog.json");
    renameSync(file, output);
    return output;
  } catch {
    throw Error("[STACK_DSH_VERIFY_FAILED] Cannot generate the DSH Web catalog. Check Docker and the selected target.");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    generateCatalog(resolveTarget(), dirname(catalogFile));
  } catch {
    console.error("[STACK_DSH_VERIFY_FAILED] Cannot generate the DSH Web catalog. Check Docker and the selected target.");
    process.exitCode = 1;
  }
}
