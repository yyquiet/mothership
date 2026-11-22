import type { createMcpModule } from "@mothership/mcp";
import type { createModelsModule } from "@mothership/models";
import type { createSkillsModule } from "@mothership/skills";
import { PublicationError, type createPublications, type DefinitionContext, type ResourceScope } from "@mothership/publications";
import type { AgentDefinition } from "../definition";

export type AgentResources = {
  models: Pick<ReturnType<typeof createModelsModule>, "published" | "visible">;
  skills: Pick<ReturnType<typeof createSkillsModule>, "published" | "visible">;
  mcp: Pick<ReturnType<typeof createMcpModule>, "published" | "visible">;
};

/** Validates pinned dependencies before publishing an Agent. */
export function createAgentValidator({ models, skills, mcp }: AgentResources) {
  return async (input: AgentDefinition, { organizationId }: DefinitionContext) => {
    if (!input.description.trim() || !input.instructions.trim() || input.instructions.includes("\0"))
      throw new PublicationError(422, "Description and system instructions are required");
    const refs = await Promise.all([
      models.published(organizationId, input.model),
      ...(input.skills ?? []).map((id) => skills.published(organizationId, id)),
      ...(input.mcp ?? []).map((id) => mcp.published(organizationId, id)),
    ]);
    if (refs.some((item) => !item)) throw new PublicationError(422, "Dependencies must be active versions in this organization");
    return input;
  };
}

/** Resolves Agent versions whose pinned dependencies are still visible to the workspace. */
export function createAgentRoster({ models, skills, mcp }: AgentResources, store: ReturnType<typeof createPublications<AgentDefinition>>) {
  return async (scope: ResourceScope) => {
    const defaults = new Set((await store.current(scope)).map(({ version }) => version.id));
    const entries = await store.publishedTo(scope);
    const mapped = await Promise.all(entries.map(async ({ resource, version }) => {
      const spec = version.definition;
      const [model, skillRefs, mcpRefs] = await Promise.all([
        models.visible(scope, spec.model),
        Promise.all((spec.skills ?? []).map((id) => skills.visible(scope, id))),
        Promise.all((spec.mcp ?? []).map((id) => mcp.visible(scope, id))),
      ]);
      if (!model || skillRefs.some((item) => !item) || mcpRefs.some((item) => !item)) return null;
      return {
        resource, version, current: defaults.has(version.id), model,
        skills: skillRefs.filter((item) => item !== null), mcp: mcpRefs.filter((item) => item !== null),
      };
    }));
    return mapped.filter((item) => item !== null);
  };
}
