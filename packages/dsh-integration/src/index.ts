import type { ResourceAccess } from "@mothership/publications";
import { createManifestRoutes } from "./routes/manifest";
import { createResourceViewerRoutes } from "./routes/resource-viewer";
import { createManifestService, type ManifestSources } from "./services/manifest";
import { createResourceViewerService, type DshViewerSources } from "./services/resource-viewer";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createResourcePreferenceRepository } from "./repositories/resource-preferences";
import { createResourcePreferenceService } from "./services/resource-preferences";

export type { DshViewerContext, DshViewerSources } from "./services/resource-viewer";
export type { DshResourcePreferences } from "./services/resource-preferences";

/** Assembles persistent member loading choices without coupling runtime consumers to storage. */
export function createDshResourcePreferences({ db }: { db: PostgresJsDatabase }) {
  return createResourcePreferenceService(db, createResourcePreferenceRepository(db));
}

/** Assembles the runtime manifest service and its HTTP endpoint. */
export function createDshIntegration({ access, ...sources }: ManifestSources & { access: ResourceAccess }) {
  return createManifestRoutes(access, createManifestService(sources));
}

/** Assembles the resource viewer invoked with the gateway's verified browser context. */
export function createDshResourceViewer(sources: DshViewerSources) {
  return createResourceViewerRoutes(createResourceViewerService(sources));
}
