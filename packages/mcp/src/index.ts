import { publicationRoutes, type PublicationDependencies, type ResourceAccess } from "@mothership/publications";
import { createMcpTransport } from "./adapters/streamable-http";
import { schema, type McpEndpoint } from "./definition";
import { createMcpRoutes, mcpPath } from "./routes/mcp";
import { createMcpPolicy, createMcpService } from "./services/mcp";

export type { McpDefinition, McpEndpoint } from "./definition";

/** Assembles MCP publishing, administration and the runtime proxy. */
export function createMcpModule(deps: PublicationDependencies & {
  access: ResourceAccess; endpoints: ReadonlyMap<string, McpEndpoint>;
}) {
  const policy = createMcpPolicy(deps.endpoints);
  const { plugin, store } = publicationRoutes({ ...deps, kind: "mcp", path: mcpPath, schema, prepare: policy.prepare });
  const service = createMcpService(deps.identity, policy, store);
  const { current, visible, published } = service;
  return { plugin: plugin.use(createMcpRoutes(deps.identity, deps.access, service, createMcpTransport())), current, visible, published };
}
