import { createResourceRoutes } from "./routes/resources";
import { createResourceService } from "./services/resources";
import { createResourceRuntime } from "./services/runtime";
import type { ExtensionResourceDependencies } from "./types";

export { resourceDeclarationSchema, type ResourceRegistration, type ResourceRegistry, type ExtensionResourceDependencies } from "./types";
export type { ResourceDeclaration, ResourceProtocol, ResourceType, ResourceDraft, ResourceDefinition } from "../contracts";

/** Registers shared publication routes and exposes only scoped readers and direct execution to other modules. */
export function createExtensionResourcesModule(deps: ExtensionResourceDependencies) {
  const service = createResourceService(deps);
  const plugin = createResourceRoutes(deps, service, createResourceRuntime(deps.access, service, deps.runtimeReference));
  const { current, visible, currentVersion, publishedVersion, store: { list } } = service;
  return { plugin, current, visible, currentVersion, publishedVersion, list, run: service.run, impact: service.impact, protocols: service.protocols };
}
export { extensionResourceErrorCodes } from "./errors";
