import type { Static, TSchema } from "elysia";
import { createPublicationRepository } from "./repositories/publications";
import { createPublicationRoutes } from "./routes/publications";
import { createPublicationService, type PrepareDefinition } from "./services/publications";
import type { PublicationDependencies, Resource } from "./types";

export { guardedUpstream } from "./adapters/upstream";
export { uuid } from "./routes/publications";
export { PublicationError } from "./types";
export type { Audience, DefinitionContext, PublicationDependencies, ResourceAccess, ResourceScope } from "./types";

/** Assembles storage and authorization for one kind of resource. */
export function createPublications<T>(options: PublicationDependencies & {
  kind: Resource["kind"]; prepare?: PrepareDefinition<T>;
}) {
  return createPublicationService({ ...options, repository: createPublicationRepository<T>(options) });
}

/** Assembles publication service and administration plugin for one kind of resource. */
export function publicationRoutes<S extends TSchema>(options: PublicationDependencies & {
  kind: Resource["kind"]; path: string; schema: S; prepare?: PrepareDefinition<Static<S>>;
}) {
  const store = createPublications<Static<S>>(options);
  return { plugin: createPublicationRoutes({ ...options, store }), store };
}
