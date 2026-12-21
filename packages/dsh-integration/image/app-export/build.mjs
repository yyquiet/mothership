import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildClient } from "../build/client.mjs";
import { buildStandaloneAssets } from "../build/standalone-assets.mjs";

const source = new URL(".", import.meta.url);
const output = resolve(process.argv[2] || fileURLToPath(new URL("dist/", source)));
await buildClient(source, output);
await buildStandaloneAssets(resolve(output, "standalone.json"));
