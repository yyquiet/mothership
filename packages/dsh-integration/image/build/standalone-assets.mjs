import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { header } from "../ustar.mjs";
import { buildClient } from "./client.mjs";

// One allowlist for both runtime releases and the server's trusted comparison copy.
const templates = ["README.md", "README.en.md", "Dockerfile", ".dockerignore", "compose.yaml", ".env.example",
  "install.sh", "start.sh", "deploy.mjs", "package.json", "package-lock.json", "config/standalone.patch.yml"];

export async function writeStandaloneAssets(directory, output) {
  const parts = [];
  for (const file of ["package.json", "host.mjs", "client.js", "cordis.patch.yml"]) {
    // Relative esbuild source labels vary with the workspace linker and are not deployment inputs.
    const source = await readFile(join(directory, file), "utf8");
    const bytes = Buffer.from(source.replace(/^\/\/ (?:\.\.\/)+(?:node_modules\/@mothership\/)?ui\/src\/[^\n]+\n/gm, ""));
    parts.push(header("package/" + file, bytes.length, 0o644), bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  parts.push(Buffer.alloc(1024));
  // Store the small inner tar with no compression. Node and Bun may choose different deflate
  // streams for identical input. The final application archive compresses this tar once.
  const archive = gzipSync(Buffer.concat(parts), { level: 0 });
  archive[9] = 255;
  const files = {};
  for (const name of templates) {
    const file = name === ".env.example" ? "env.example" : name;
    files[name] = await readFile(new URL("../standalone/" + file, import.meta.url), "utf8");
  }
  const { name, version } = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  const result = JSON.stringify({ files, name, version, appearance: archive.toString("base64") });
  if (output) await writeFile(output, result);
  return result;
}

export async function buildStandaloneAssets(output) {
  // Source checkouts have no release directory. Build once per server process, never on a user workbench.
  const scratch = await mkdtemp(join(tmpdir(), "standalone-appearance-"));
  try {
    await buildClient(new URL("../appearance/", import.meta.url), scratch);
    return await writeStandaloneAssets(scratch, output);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
