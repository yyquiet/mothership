import type { ResourceAccess } from "@mothership/publications";
import { createManifestRoutes } from "./routes/manifest";
import { createManifestService, type ManifestSources } from "./services/manifest";

/** Assembles the runtime manifest service and its HTTP endpoint. */
export function createDshIntegration({ access, ...sources }: ManifestSources & { access: ResourceAccess }) {
  return createManifestRoutes(access, createManifestService(sources));
}
