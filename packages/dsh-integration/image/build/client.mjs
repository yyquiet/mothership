import injection from "../injection.json" with { type: "json" };
import { checkCatalog, portableCatalog, resolveTarget } from "../../build.mjs";
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Packages a native Host and a ModuleLoader Client using the renderer's existing React. */
export async function buildClient(source, target, clientEntry) {
  const directory = fileURLToPath(source);
  const output = resolve(target || resolve(directory, "dist"));
  const manifest = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8"));
  await mkdir(output, { recursive: true });
  // Pin strictness for reproducible redistributable code across image and workspace builds.
  const standalone = injection.entries.some(row => row.standalone && row.client === manifest.name);
  if (standalone) manifest.engines = { ...manifest.engines, dsh: resolveTarget().version };
  const options = standalone ? { tsconfigRaw: { compilerOptions: { alwaysStrict: true } } } : {};
  await buildHost(directory, resolve(directory, "host.mjs"), resolve(output, "host.mjs"), options);
  if (manifest.dsh.bundle) await copyFile(resolve(directory, "cordis.patch.yml"), resolve(output, "cordis.patch.yml"));
  const client = await build({
    absWorkingDir: directory,
    entryPoints: [clientEntry ?? resolve(directory, "client.mjs")],
    bundle: true,
    platform: "browser",
    ...options,
    format: "cjs",
    external: ["react"],
    write: false,
  });
  await writeFile(
    resolve(output, "client.js"),
    `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:require=>{const module={exports:{}};const exports=module.exports;\n` +
      client.outputFiles[0].text +
      "\nreturn module.exports;}});\n",
  );
  await writeFile(resolve(output, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
}

/** The self-check adapter uses the same ESM dependency closure as a managed Host. */
export async function buildHost(directory, entry, outfile, options = {}) {
  await build({
    absWorkingDir: directory,
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    external: ["@deepseek-ai/*"],
    // Embed data only. A signed Host must never read a catalog from the member's machine.
    plugins: [{ name: "selected-dsh-catalog", setup(builder) {
      builder.onResolve({ filter: /^\.\/catalog-source\.mjs$/ }, () => ({ path: "catalog", namespace: "dsh" }));
      builder.onLoad({ filter: /.*/, namespace: "dsh" }, () => {
        const target = resolveTarget();
        const catalog = checkCatalog(target, process.env.DSH_BUILD_CATALOG);
        return { contents: JSON.stringify(portableCatalog(target, catalog)), loader: "json" };
      });
    } }],
    banner: { js: 'import { createRequire as __msRequire } from "node:module";const require=__msRequire(import.meta.url);' },
    format: "esm",
    outfile,
    ...options,
  });
}
