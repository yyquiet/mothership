import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Use the installed package's CLI declaration, including when the publisher moves the entry file. */
export async function nativeCli(directory, version) {
  const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  const file = manifest.bin?.dsh?.replace(/^\.\//, "");
  if (manifest.name !== "@deepseek-ai/dsh" || manifest.version !== version ||
      !file || !file.split("/").every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part)))
    throw Error("Incompatible DSH CLI");
  return join(directory, file);
}
