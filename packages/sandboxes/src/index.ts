import { Elysia, type AnyElysia } from "elysia";
import { createRuntimeLock, createWorkspaceRepository } from "./repositories/workspaces";
import { createRecoveryRoutes } from "./routes/recovery";
import { createRecoveryService } from "./services/recovery";
import { createRuntimeRoutes } from "./routes/runtime";
import { createWorkspaceRoutes } from "./routes/workspaces";
import { createRuntimeService } from "./services/runtime";
import { createWorkspaceService } from "./services/workspaces";
import type { SandboxDependencies } from "./types";

export { planMemberWorkspaces } from "./repositories/workspaces";
export { WorkspaceError } from "./types";
export { createCluster, ClusterError, type Cluster } from "./adapters/cluster";
export { createToolSandboxRuntime, type ToolSandboxAllocation, type ToolSandboxRuntime } from "./adapters/tool-sandbox";
export { credentialInstance, resourceKey } from "./adapters/resource-key";
export { relayKey } from "./adapters/relay-key";
export { initializeBuiltinPool, initializeBuiltinResources } from "./adapters/builtin-runtime";

/** Assembles the durable lifecycle worker and its organization and platform APIs. */
export function createSandboxesModule({ db, ...deps }: SandboxDependencies) {
  const repo = createWorkspaceRepository(db, deps.onWorkspaceDeleted);
  const exclusive = createRuntimeLock(db);
  const runtime = createRuntimeService(deps, repo, exclusive);
  const toolRuntime = createRuntimeService(deps, repo, exclusive, "tool");
  if (runtime.defaultPoolId === toolRuntime.defaultPoolId || runtime.defaultNodeId === toolRuntime.defaultNodeId)
    throw new Error("工作台和工具沙盒的内置池及节点必须使用独立标识。");
  const service = createWorkspaceService(deps, repo, runtime, exclusive);
  const routes = createWorkspaceRoutes(deps.identity, service, runtime);
  const plugins: AnyElysia[] = [routes.plugin, createRuntimeRoutes(routes.actor, runtime),
    createRecoveryRoutes(routes.actor, createRecoveryService(deps, repo, runtime, exclusive)),
    createRuntimeRoutes(routes.actor, toolRuntime, "/api/sandbox-resources")];
  const plugin = new Elysia().use(plugins);
  return { plugin, service, initialize: async () => { await runtime.initialize(); await toolRuntime.initialize(); } };
}

export { workspaceErrorCodes } from "./types";
