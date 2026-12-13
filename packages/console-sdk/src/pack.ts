#!/usr/bin/env bun
import { pack } from "./index";
const read = async (name: string) => ((await Bun.file(name).exists()) ? Bun.file(name).text() : undefined);
const bytes = pack(await Bun.file("manifest.json").json(), await read("server.mjs"), await read("web.mjs"));
await Bun.write("extension.zip", bytes);
console.info("extension.zip", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
