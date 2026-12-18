import type { PublicationDependencies, ResourceAccess } from "@mothership/publications";
import type { ModelGateway } from "./definition";
import { createManagedModelService } from "./services/gateway";
import { createGatewayRoutes } from "./routes/gateway";
import type { GatewayManagement } from "./gateway-types";

export { modelErrorCodes } from "./errors";
export type { ModelDefinition, ModelGateway } from "./definition";

/** Assembles the platform model catalog and its workspace runtime, even when LiteLLM is offline. */
export function createModelsModule(deps: PublicationDependencies & { access: ResourceAccess; gateway: ModelGateway | null; management: GatewayManagement }) {
  const service = createManagedModelService(deps);
  return { plugin: createGatewayRoutes(deps.identity, deps.access, service), current: service.current, visible: service.visible, published: service.published,
    extensions: service.extensions, runtime: service.runtime.issue, reconcile: service.reconcile, personalUsage: service.personalUsage, workspaceCatalog: service.workspaceCatalog };
}
