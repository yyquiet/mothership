import { systemPublicationRoutes, type SystemPublicationDependencies } from "@mothership/publications";
import { Elysia } from "elysia";
import type { AgentDefinition } from "../contracts";
import { createAgentCheckRoutes, type AgentReferenceReaders } from "./routes/check";
import { agentSchema } from "./routes/definition";
import { createAgentGrantReader, createAgentImpact, createAgentRuntime } from "./services/agents";
import { createAgentDependencyRules, presentAgentDefinition, type AgentResources } from "./services/dependencies";

export type { AgentDefinition } from "../contracts";

/** Assembles platform Agent publishing, dependency impact and runtime access. */
export function createAgentsModule(deps: SystemPublicationDependencies & AgentResources & AgentReferenceReaders) {
  const path = "/api/agents";
  const rules = createAgentDependencyRules(deps);
  const { plugin: publication, store } = systemPublicationRoutes<typeof agentSchema, AgentDefinition>({
    ...deps, ...rules, kind: "agent", path, schema: agentSchema, presentVersion: presentAgentDefinition,
  });
  const plugin = new Elysia({ name: "mothership.agents" }).use(publication).use(createAgentCheckRoutes(deps, path, store, rules));
  return { plugin, publishedVersion: store.publishedVersion, publishedForGrant: createAgentGrantReader(store, rules), ...createAgentRuntime(deps, store), ...createAgentImpact(deps, store) };
}
export { agentErrorCodes } from "./errors";
