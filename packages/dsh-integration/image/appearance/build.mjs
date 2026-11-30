import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const directory = fileURLToPath(new URL(".", import.meta.url));
const output = resolve(process.argv[2] || fileURLToPath(new URL("./dist", import.meta.url)));
await mkdir(output, { recursive: true });
await build({ entryPoints: [resolve(directory, "host.mjs")], bundle: true, platform: "node", format: "esm",
  outfile: resolve(output, "host.mjs") });
const client = await build({ entryPoints: [resolve(directory, "client.mjs")], bundle: true, platform: "browser", format: "cjs",
  external: ["react"], write: false });
const manifest = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8"));
await writeFile(resolve(output, "client.js"),
  `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:require=>{const module={exports:{}};const exports=module.exports;\n`
  + client.outputFiles[0].text + "\nreturn module.exports;}});\n");
await writeFile(resolve(output, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
