import type { ResourceAccess, ResourceScope, SystemPublicationDependencies } from "@mothership/publications";
import type { ToolSandboxRuntime } from "@mothership/sandboxes";
import { createMcpSandboxLeases } from "./adapters/tool-sandbox";
import { createMcpRepository } from "./repositories/mcp";
import { createMcpRoutes, type McpDependencyImpact, type McpDependencyReferences } from "./routes/mcp";
import { createMcpService } from "./services/mcp";
import { createMcpRuntime } from "./services/runtime";

export { mcpErrorCodes } from "./errors";
export type { McpDefinition } from "./definition";
export type { McpDependencyImpact } from "./routes/mcp";
export { projectMemberMcp } from "./services/member-view";

/** Assembles platform MCP configuration, publication and isolated runtime for HTTP and stdio. */
export function createMcpModule(deps: SystemPublicationDependencies & {
  access: ResourceAccess;
  secret: string;
  toolRuntime?: ToolSandboxRuntime;
  runnerImage?: string;
  authorizeAgent?: (scope: ResourceScope, agentVersionId: string, mcpVersionId: string) => Promise<boolean>;
  dependencyReferences?: McpDependencyReferences;
  dependencyImpact?: McpDependencyImpact;
}) {
  const repo = createMcpRepository(deps.db), leases = createMcpSandboxLeases(deps.toolRuntime, repo);
  const service = createMcpService({ ...deps, runnerImage: deps.runnerImage ?? "mothership-mcp-runner:1.0.0",
    onDelete: async ids => { await runtime.stopVersions(ids); } }, repo, leases);
  const runtime = createMcpRuntime(deps, service, leases);
  const plugin = createMcpRoutes(deps.identity, service, runtime, deps.dependencyImpact, deps.dependencyReferences);
  const { current, visible, publishedVersion, currentVersion, publishedForResource, publishedTo } = service;
  return { plugin, current, visible, publishedVersion, currentVersion, publishedForResource, publishedTo,
    list: service.store.list, reconcile: runtime.reconcile, close: runtime.close };
}
