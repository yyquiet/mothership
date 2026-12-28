import { packDiagnostic, SdkError } from "./errors";
import { isBuiltin } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ContractError, pack, type Extension } from "./index";

/** 只在开发机加载可信声明。独立打包各入口，不执行入口模块。 */
export async function buildExtension(directory: string) {
  const source: Extension = (await import(pathToFileURL(resolve(directory, "extension.ts")).href)).default;
  async function bundle(file: string | undefined, target: "bun" | "browser") {
    if (!file) return;
    const params = { entry: target === "bun" ? "server.mjs" : "web.mjs" };
    if (!await Bun.file(resolve(directory, file)).exists()) throw new ContractError(file, "Missing entry file", "SDK_ENTRY_MISMATCH", params);
    let nativeModule = false;
    const result = await Bun.build({
      throw: false,
      entrypoints: [resolve(directory, file)], root: resolve(directory), format: "esm", target,
      packages: "bundle", external: ["react", "react-dom", "*.node"],
      // Bun 的浏览器目标可能把内置模块替换为空对象。保留引用让独立入口检查拒绝它。
      plugins: [{ name: "host-modules", setup(builder) {
        builder.onResolve({ filter: /./ }, ({ path }) => isBuiltin(path) ? { path, external: true } : undefined);
        // npm 包的 main 可能直接指向二进制文件，只有解析完包路径后才能识别。
        builder.onLoad({ filter: /\.node$/ }, () => {
          nativeModule = true;
          throw new Error("Native modules are unsupported");
        });
        // 仓库的自动 JSX 配置会覆盖 Bun.build 的 classic 选项，入口 JSX 必须使用 register 注入的 React。
        if (target === "browser") builder.onLoad({ filter: /\.[jt]sx$/ }, async ({ path }) => ({
          loader: path.endsWith(".tsx") ? "tsx" : "jsx",
          contents: "/** @jsxRuntime classic */\n" + await Bun.file(path).text(),
        }));
      } }],
      jsx: { runtime: "classic", factory: "React.createElement" },
    });
    if (nativeModule) throw new ContractError(file, "Native modules are unsupported", "SDK_ENTRY_IMPORT", params);
    if (!result.success) {
      const error = result.logs.find(log => log.level === "error");
      const code = error?.name === "ResolveMessage" ? "SDK_BUILD_RESOLVE" : "SDK_ENTRY_INVALID";
      throw new ContractError(file, error?.message ?? "Build failed", code, params);
    }
    if (result.outputs.length !== 1 || result.outputs[0]?.kind !== "entry-point")
      throw new ContractError(file, "Expected a single ESM entry", "SDK_BUILD_OUTPUT", params);
    return result.outputs[0]!.text();
  }
  const [server, web] = await Promise.all([bundle(source.entry?.server, "bun"), bundle(source.entry?.web, "browser")]);
  return pack(source, server, web);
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
    const entry = error instanceof SdkError && error.params?.entry;
    const hint = entry === "server.mjs" || entry === "web.mjs" ? ` Entry: ${entry}.` : "";
    console.error(packDiagnostic(error instanceof SdkError ? error.code : stage) + hint);
    process.exitCode = 1;
  }
}
