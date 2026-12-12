import type { Static, TSchema } from "elysia";
import { createPublicationRepository } from "./repositories/publications";
import { createPublicationRoutes } from "./routes/publications";
import { createPublicationService, type PrepareDefinition } from "./services/publications";
import type { PublicationDependencies, Resource } from "./types";
import type { SystemResourceKind } from "../contracts";
import { createSystemPublicationRoutes, type SystemPublicationPresentation } from "./routes/system";
import { createSystemPublicationService, type SystemPublicationDependencies, type SystemPublicationHooks } from "./services/system";

export { hasGrantGap, organizationImpact, type PublicationScope } from "./services/impact";
export { guardedUpstream } from "./adapters/upstream";
export { uuid } from "./routes/publications";
export { PublicationError } from "./types";
export type { Audience, DefinitionContext, PublicationDependencies, ResourceAccess, ResourceScope } from "./types";
export { createSystemPublicationRoutes } from "./routes/system";
export { requirePublicationPermission } from "./services/system";
export { systemPublicationTransaction } from "./repositories/system";
export type { SystemPublicationContext, SystemPublicationAfterDeleteContext, SystemPublicationDependencies, SystemPublicationHooks } from "./services/system";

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

/** Assembles one kind of platform-owned system resource. */
export function createSystemPublications<Draft, Definition = Draft>(options:
  SystemPublicationDependencies & { kind: SystemResourceKind } & SystemPublicationHooks<Draft, Definition>) {
  return createSystemPublicationService<Draft, Definition>(options);
}

/** Assembles a platform resource store and shared administrative routes. */
export function systemPublicationRoutes<Schema extends TSchema, Definition = Static<Schema>>(options:
  SystemPublicationDependencies & SystemPublicationHooks<Static<Schema>, Definition> & SystemPublicationPresentation<Static<Schema>, Definition> & {
    kind: SystemResourceKind; path: string; schema: Schema;
  }) {
  const store = createSystemPublications<Static<Schema>, Definition>(options);
  return { plugin: createSystemPublicationRoutes<Schema, Definition>({ ...options, store }), store };
}
