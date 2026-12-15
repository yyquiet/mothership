import { extensionRoutes } from "./routes/extensions";
import { createRuntime } from "./services/runtime";
import type { Dependencies } from "./types";
export { modelInstallations } from "./repositories/installations";

/** 启动装载期望版本；安全模式保留管理与恢复入口。 */
export function createConsoleExtensions(deps: Dependencies) {
  const runtime = createRuntime(deps);
  const { start, close, appearance, registry } = runtime;
  return { schedules: runtime.schedules, plugin: extensionRoutes(deps, runtime), start, close, appearance, registry };
}
