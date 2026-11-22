import { publicationRoutes, type PublicationDependencies } from "@mothership/publications";
import { agentSchema } from "./routes/definition";
import { createAgentRoster, createAgentValidator, type AgentResources } from "./services/agents";

export type { AgentDefinition } from "./definition";

/** Assembles Agent publishing and runtime access. */
export function createAgentsModule(deps: PublicationDependencies & AgentResources) {
  const { plugin, store } = publicationRoutes({
    ...deps, kind: "agent", path: "/api/organizations/:organizationId/agents",
    schema: agentSchema, prepare: createAgentValidator(deps),
  });
  return { plugin, roster: createAgentRoster(deps, store) };
}
