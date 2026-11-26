import { Elysia } from "elysia";
import { createRuntimeLock, createWorkspaceRepository } from "./repositories/workspaces";
import { createRuntimeRoutes } from "./routes/runtime";
import { createWorkspaceRoutes } from "./routes/workspaces";
import { createRuntimeService } from "./services/runtime";
import { createWorkspaceService } from "./services/workspaces";
import type { SandboxDependencies } from "./types";

export { planMemberWorkspaces } from "./repositories/workspaces";
export { WorkspaceError } from "./types";
export { createCluster, type Cluster } from "./adapters/cluster";
export { credentialInstance, resourceKey } from "./adapters/resource-key";
export { relayKey } from "./adapters/relay-key";
export { initializeBuiltinPool, initializeBuiltinResources } from "./adapters/builtin-runtime";

/** Assembles the durable lifecycle worker and its organization and platform APIs. */
export function createSandboxesModule({ db, ...deps }: SandboxDependencies) {
  const repo = createWorkspaceRepository(db);
  const exclusive = createRuntimeLock(db);
  const runtime = createRuntimeService(deps, repo, exclusive);
  const service = createWorkspaceService(deps, repo, runtime, exclusive);
  const routes = createWorkspaceRoutes(deps.identity, service, runtime);
  const plugin = new Elysia().use(routes.plugin).use(createRuntimeRoutes(routes.actor, runtime));
  return { plugin, service, initialize: runtime.initialize };
}
