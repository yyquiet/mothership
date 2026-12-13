import { extensionRoutes } from "./routes/extensions";
import { createRuntime } from "./services/runtime";
import type { Dependencies } from "./types";

/** Load only at startup. The management routes remain available in safe mode. */
export function createConsoleExtensions(deps: Dependencies) {
  const runtime = createRuntime(deps);
  const { start, close, appearance, registry } = runtime;
  return { plugin: extensionRoutes(deps, runtime), start, close, appearance, registry };
}
