import { createWorkspaceRepository } from "./repositories/workspaces";
import { createWorkspaceRoutes } from "./routes/workspaces";
import { createWorkspaceService } from "./services/workspaces";
import type { SandboxDependencies } from "./types";

export { WorkspaceError } from "./types";
export { createCluster, type Cluster } from "./adapters/cluster";
export { credentialInstance, resourceKey } from "./adapters/resource-key";
export { relayKey } from "./adapters/relay-key";

/** Assembles workspace storage, lifecycle and HTTP endpoints. */
export function createSandboxesModule({ db, ...deps }: SandboxDependencies) {
  const service = createWorkspaceService(deps, createWorkspaceRepository(db));
  return { plugin: createWorkspaceRoutes(deps.identity, service), service };
}
