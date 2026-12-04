import type { AgentReferenceFields, ResourceDependencyImpact } from "@mothership/publications/contracts";

/** Text shown and applied by a published Agent. */
export type AgentInstructions = { description: string; instructions: string };

/** Resource IDs mapped to their exact Skill and MCP version IDs. */
export type AgentPins = { skills: Record<string, string>; mcp: Record<string, string>; knowledge?: Record<string, string> };

/** Resource selections and the version pins maintained by the server. */
export type AgentDraft = AgentInstructions & {
  skills?: string[];
  mcp?: string[];
  /** Knowledge selections pin platform bindings, while upstream documents and settings remain live. */
  knowledge?: string[];
  pins?: AgentPins;
  /** Original versions shown when reviewing an explicitly upgraded candidate. */
  previousPins?: AgentPins;
  refreshDependencies?: boolean;
};

/** The published snapshot stores exact version IDs; migrated definitions may omit empty arrays. */
export type AgentDefinition = AgentInstructions & { skills?: string[]; mcp?: string[]; knowledge?: string[] };

/** A draft or active publication that pins a given dependency version. */
export type AgentDependencyReference = Omit<AgentDependencyImpact, "reason">;

/** The same reference limited to the organizations affected by a proposed change. */
export type AgentDependencyImpact = Extract<ResourceDependencyImpact, AgentReferenceFields>;

/** Keeps missing version IDs in the draft so an administrator can explicitly remove them. */
export function selectionsFromVersionIds(versionIds: string[], catalog: { id: string; versions: { id: string }[] }[]) {
  const ids = new Set(versionIds);
  const owners = new Map(catalog.flatMap(({ id, versions }) => versions
    .filter((version) => ids.has(version.id)).map((version) => [version.id, id] as const)));
  return Object.fromEntries(versionIds.map((id) => [owners.get(id) ?? id, id]));
}
