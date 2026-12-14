import { createCloudDshReleaseRoutes, type CloudReleaseAccess } from "./routes/cloud-release";
import { readCloudDshRelease } from "./services/cloud-release";
import { createManifestRoutes, type ManifestAccess } from "./routes/manifest";
import { createResourceViewerRoutes } from "./routes/resource-viewer";
import { createManifestService, type ManifestSources } from "./services/manifest";
import { createResourceViewerService, type DshViewerSources } from "./services/resource-viewer";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createResourcePreferenceRepository } from "./repositories/resource-preferences";
import { createResourcePreferenceService } from "./services/resource-preferences";

export type { DshViewerContext, DshViewerSources } from "./services/resource-viewer";
export type { DshPreferenceScope } from "./repositories/resource-preferences";
export type { DshResourcePreferences } from "./services/resource-preferences";

/** Assembles persistent member loading choices without coupling runtime consumers to storage. */
export function createDshResourcePreferences({ db }: { db: PostgresJsDatabase }) {
  return createResourcePreferenceService(db, createResourcePreferenceRepository(db));
}

/** Assembles the runtime manifest service and its HTTP endpoint. */
export function createDshIntegration({ access, ...sources }: ManifestSources & { access: ManifestAccess }) {
  return createManifestRoutes(access, createManifestService(sources));
}

/** Assembles the resource viewer invoked with the gateway's verified browser context. */
export function createDshResourceViewer(sources: DshViewerSources) {
  return createResourceViewerRoutes(createResourceViewerService(sources));
}

/** Loads the sealed release and assembles its download route. */
export async function createCloudDshRelease(directory: string, access: CloudReleaseAccess) {
  const release = await readCloudDshRelease(directory);
  return { descriptor: release.descriptor, routes: createCloudDshReleaseRoutes(release, access) };
}
