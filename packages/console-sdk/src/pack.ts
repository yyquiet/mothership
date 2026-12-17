import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ContractError, pack, type Extension } from "./index";

/** 只在开发机加载可信声明。独立打包各入口，不执行入口模块。 */
export async function buildExtension(directory: string) {
  const source: Extension = (await import(pathToFileURL(resolve(directory, "extension.ts")).href)).default;
  async function bundle(file: string | undefined, target: "bun" | "browser") {
    if (!file) return;
    if (!await Bun.file(resolve(directory, file)).exists()) throw new ContractError(file, "缺少入口文件");
    const result = await Bun.build({
      entrypoints: [resolve(directory, file)], root: resolve(directory), format: "esm", target,
      packages: "external", jsx: { runtime: "classic", factory: "React.createElement" },
    });
    if (!result.success || result.outputs.length !== 1) throw new AggregateError(result.logs, file + " 需要单文件 ESM");
    return result.outputs[0]!.text();
  }
  const [server, web] = await Promise.all([bundle(source.entry?.server, "bun"), bundle(source.entry?.web, "browser")]);
  return pack(source, server, web);
}

if (import.meta.main) {
  const directory = process.argv[2];
  if (!directory) throw Error("用法：bun run extension:pack <扩展目录> [输出文件]");
  const bytes = await buildExtension(directory);
  const output = process.argv[3] ?? resolve(directory, "extension.zip");
  await Bun.write(output, bytes);
  console.info(output, new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
}
