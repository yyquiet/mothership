import { packDiagnostic, SdkError } from "./errors";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ContractError, pack, verifyThemeAssets, type Extension } from "./index";
import { assertPureThemeSource } from "./declaration";

/** 只在开发机加载可信声明。独立打包各入口，不执行入口模块。 */
export async function buildExtension(directory: string) {
  const source: Extension = (await import(pathToFileURL(resolve(directory, "extension.ts")).href)).default;
  assertPureThemeSource(source);
  async function bundle(file: string | undefined, target: "bun" | "browser") {
    if (!file) return;
    if (!await Bun.file(resolve(directory, file)).exists()) throw new ContractError(file, "缺少入口文件", "SDK_ENTRY_MISMATCH");
    const result = await Bun.build({
      throw: false,
      entrypoints: [resolve(directory, file)], root: resolve(directory), format: "esm", target,
      packages: "external", jsx: { runtime: "classic", factory: "React.createElement" },
    });
    if (!result.success || result.outputs.length !== 1) throw new SdkError("SDK_ENTRY_INVALID", "Expected a single ESM entry.");
    return result.outputs[0]!.text();
  }
  const [server, web] = await Promise.all([bundle(source.entry?.server, "bun"), bundle(source.entry?.web, "browser")]);
  const bytes = pack(source, server, web);
  const theme = source.contributes.theme;
  await verifyThemeAssets(theme);
  return bytes;
}

if (import.meta.main) {
  const directory = process.argv[2];
  let stage: SdkError["code"] = "SDK_READ_FAILED";
  try {
    if (!directory) throw new SdkError("SDK_USAGE", "Missing directory.");
    const bytes = await buildExtension(directory);
    const output = process.argv[3] ?? resolve(directory, "extension.zip");
    stage = "SDK_WRITE_FAILED";
    await Bun.write(output, bytes);
    console.info(output, new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
  } catch (error) {
    console.error(packDiagnostic(error instanceof SdkError ? error.code : stage));
    process.exitCode = 1;
  }
}
