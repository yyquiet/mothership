import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL(".", import.meta.url));
const output = resolve(process.argv[2] || resolve(directory, "dist"));
const manifest = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8"));
await mkdir(output, { recursive: true });
await build({ entryPoints: [resolve(directory, "host.mjs")], bundle: true, platform: "node", format: "esm",
  outfile: resolve(output, "host.mjs") });
const client = await build({ entryPoints: [resolve(directory, "client.mjs")], bundle: true, platform: "browser", format: "cjs",
  external: ["react"], write: false });
await writeFile(resolve(output, "client.js"),
  `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:require=>{const module={exports:{}};const exports=module.exports;\n`
  + client.outputFiles[0].text + "\nreturn module.exports;}});\n");
await writeFile(resolve(output, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
