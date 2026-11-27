import type { ResourceDependencyImpact } from "@mothership/publications/contracts";

/** Text shown and applied by a published Agent. */
export type AgentInstructions = { description: string; instructions: string };

/** Resource selections and the version pins maintained by the server. */
export type AgentDraft = AgentInstructions & {
  skills?: string[];
  mcp?: string[];
  pins?: { skills: Record<string, string>; mcp: Record<string, string> };
  refreshDependencies?: boolean;
};

/** The published snapshot stores exact version IDs; migrated definitions may omit empty arrays. */
export type AgentDefinition = AgentInstructions & { skills?: string[]; mcp?: string[] };

/** A draft or active publication that pins a given dependency version. */
export type AgentDependencyReference = Omit<ResourceDependencyImpact, "reason">;

/** The same reference limited to the organizations affected by a proposed change. */
export type AgentDependencyImpact = ResourceDependencyImpact;
