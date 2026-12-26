import { extensionRoutes } from "./routes/extensions";
import { createRuntime } from "./services/runtime";
import type { Dependencies } from "./types";
export { consoleExtensionErrorCodes } from "./errors";
export { exposeServices, type BuiltinServices } from "./services/service-rpc";
export { modelInstallations } from "./repositories/installations";
export { recordModelChange } from "./repositories/events";

/** Load only at startup. The management routes remain available in safe mode. */
export function createConsoleExtensions(deps: Dependencies) {
  const runtime = createRuntime(deps);
  const { start, close, appearance, registry } = runtime;
  return { clients: runtime.clients, schedules: runtime.schedules, plugin: extensionRoutes(deps, runtime), start, close, appearance, registry,
    workbenchAppearance: runtime.workbenchAppearance };
}
