import { publicationRoutes, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { schema, type ModelGateway } from "./definition";
import { createModelGrants } from "./repositories/grants";
import { createModelRoutes, modelPath } from "./routes/models";
import { createModelPolicy, createModelService } from "./services/models";
import { createManagedModelService } from "./services/gateway";
import { createGatewayRoutes } from "./routes/gateway";
import type { GatewayManagement } from "./gateway-types";

export type { ModelDefinition, ModelGateway } from "./definition";

/** Assembles the model catalog, publications and completion endpoints. */
export function createModelsModule(deps: PublicationDependencies & { access: ResourceAccess; gateway: ModelGateway | null; management?: GatewayManagement }) {
  const { db, identity, gateway, access } = deps;
  if (deps.management) {
    const service = createManagedModelService({ ...deps, management: deps.management });
    return { plugin: createGatewayRoutes(identity, access, service), current: service.current, visible: service.visible, published: service.published,
      runtime: service.runtime.issue, reconcile: service.reconcile, personalUsage: service.personalUsage, workspaceCatalog: service.workspaceCatalog };
  }
  const grants = createModelGrants(db);
  const policy = createModelPolicy(grants, gateway);
  const { plugin, store } = publicationRoutes({ ...deps, kind: "model", path: modelPath, schema, prepare: policy.prepare });
  const service = createModelService(identity, grants, gateway, policy, store);
  const { current, visible, published, workspaceCatalog, personalUsage } = service;
  return { plugin: plugin.use(createModelRoutes(identity, access, gateway, service)), current, visible, published,
    workspaceCatalog, personalUsage,
    runtime: undefined, reconcile: async () => undefined };
}
