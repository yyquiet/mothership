import { publicationRoutes, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { schema, type ModelGateway } from "./definition";
import { createModelGrants } from "./repositories/grants";
import { createModelRoutes, modelPath } from "./routes/models";
import { createModelPolicy, createModelService } from "./services/models";

export type { ModelDefinition, ModelGateway } from "./definition";

/** Assembles the model catalog, publications and completion endpoints. */
export function createModelsModule(deps: PublicationDependencies & { access: ResourceAccess; gateway: ModelGateway | null }) {
  const { db, identity, gateway, access } = deps;
  const grants = createModelGrants(db);
  const policy = createModelPolicy(grants, gateway);
  const { plugin, store } = publicationRoutes({ ...deps, kind: "model", path: modelPath, schema, prepare: policy.prepare });
  const service = createModelService(identity, grants, gateway, policy, store);
  const { current, visible, published } = service;
  return { plugin: plugin.use(createModelRoutes(identity, access, gateway, service)), current, visible, published };
}
