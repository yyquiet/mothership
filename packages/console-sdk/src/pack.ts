#!/usr/bin/env bun
import { ZodError } from "zod";
import { packDiagnostic, SdkError } from "./errors";
import { pack } from "./index";

const read = async (name: string) => ((await Bun.file(name).exists()) ? Bun.file(name).text() : undefined);
let stage: SdkError["code"] = "SDK_READ_FAILED";
try {
  const [manifest, server, web] = await Promise.all([Bun.file("manifest.json").text(), read("server.mjs"), read("web.mjs")]);
  stage = "SDK_MANIFEST_INVALID";
  const input = JSON.parse(manifest);
  stage = "SDK_ENTRY_INVALID";
  const bytes = pack(input, server, web);
  stage = "SDK_WRITE_FAILED";
  await Bun.write("extension.zip", bytes);
  console.info("extension.zip", new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
} catch (error) {
  const code = error instanceof SdkError ? error.code : error instanceof ZodError ? "SDK_MANIFEST_INVALID" : stage;
  console.error(packDiagnostic(code, process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "zh"));
  process.exitCode = 1;
}
