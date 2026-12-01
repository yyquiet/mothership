import type { createSystemPublications, ResourceScope, SystemPublicationContext, SystemPublicationDependencies } from "@mothership/publications";
import type { ResourceImpactProposal, ResourceReference } from "@mothership/publications/contracts";
import type { AgentDefinition, AgentDraft, AgentDependencyImpact, AgentDependencyReference } from "../../contracts";
import { presentAgentDefinition, resolveVisibleDependencies, type AgentResources } from "./dependencies";

export type AgentStore = ReturnType<typeof createSystemPublications<AgentDraft, AgentDefinition>>;
type Context = SystemPublicationContext<AgentDraft, AgentDefinition>;
type Kind = "skill" | "mcp" | "knowledge";

/** Finds Agent publications still usable in the workspace and authorizes their exact dependency calls. */
export function createAgentRuntime(resources: AgentResources, store: AgentStore) {
  const resolve = resolveVisibleDependencies(resources);
  const resolvePolicy = resolveVisibleDependencies(resources, true);
  const permits = async (scope: ResourceScope, kind: "skills" | "mcp" | "knowledge", agentVersionId: string, versionId: string) => {
    const entry = await store.visible(scope, agentVersionId);
    return !!entry?.version.definition[kind]?.includes(versionId) && !!await resolve(scope, entry.version.definition);
  };
  const permitsKnowledge = async (scope: ResourceScope, agentVersionId: string, versionId: string) => {
    const entry = await store.visible(scope, agentVersionId);
    if (!entry?.version.definition.knowledge?.includes(versionId) || !await resolvePolicy(scope, entry.version.definition)) return false;
    // Dependency checks may wait on the database; re-read the Agent immediately before delivery too.
    return !!(await store.visible(scope, agentVersionId))?.version.definition.knowledge?.includes(versionId);
  };
  async function roster(scope: ResourceScope) {
    const entries = await store.publishedTo(scope);
    const rows = await Promise.all(entries.map(async ({ resource, version }) => {
      const deps = await resolve(scope, version.definition);
      return deps ? { resource, version: { ...version, definition: presentAgentDefinition(version.definition) },
        current: resource.currentVersionId === version.id, ...deps } : null;
    }));
    return rows.filter((item) => item !== null);
  }

  return {
    roster,
    /** Intended for the scoped MCP proxy. A different Agent version cannot borrow this pin. */
    canUseMcp: (scope: ResourceScope, agentVersionId: string, mcpVersionId: string) => permits(scope, "mcp", agentVersionId, mcpVersionId),
    /** Only the selected binding can be invoked by this Agent; current library policy still applies. */
    canUseKnowledge: permitsKnowledge,
    /** Intended for artifact access identifying a specific Agent version. */
    canUseSkill: (scope: ResourceScope, agentVersionId: string, skillVersionId: string) => permits(scope, "skills", agentVersionId, skillVersionId),
    /** The runtime downloads an artifact once for all usable presets that pin its version. */
    async canUseSkillVersion(scope: ResourceScope, skillVersionId: string) {
      const candidates = (await store.publishedTo(scope)).filter(({ version }) => version.definition.skills?.includes(skillVersionId));
      return (await Promise.all(candidates.map(({ version }) => resolve(scope, version.definition)))).some(Boolean);
    },
  };
}

/** Reports which Agent drafts and available versions refer to the proposed dependency changes. */
export function createAgentImpact(resources: AgentResources & Pick<SystemPublicationDependencies, "identity">, store: AgentStore) {
  async function references(actor: Context["actor"], keys: ("skills" | "mcp" | "knowledge")[], versionIds: readonly string[],
    includeWithdrawn: boolean, connection?: Context["connection"]) {
    const targets = new Set(versionIds);
    const refs: AgentDependencyReference[] = [];
    for (const entry of await store.list(actor, connection)) {
      for (const version of entry.versions) {
        if (!includeWithdrawn && version.withdrawnAt) continue;
        const ids = keys.flatMap((key) => (version.definition[key] ?? []).filter((id) => targets.has(id)));
        if (ids.length) refs.push({ agentId: entry.id, agentName: version.name, agentVersionId: version.id, agentVersionNumber: version.number,
          organizationIds: entry.organizationIds, dependencyVersionIds: ids });
      }
      const draft = entry.draft;
      const ids = keys.flatMap((key) => Object.values(draft?.definition.pins?.[key] ?? {}).filter((id) => targets.has(id)));
      if (draft && ids.length) refs.push({ agentId: entry.id, agentName: draft.name, agentVersionId: null, agentVersionNumber: null,
        organizationIds: entry.organizationIds, dependencyVersionIds: ids });
    }
    return refs;
  }
  return {
    /** Lists every persisted reference without applying the proposal's impact or policy filters. */
    async dependencyReferences(actor: Context["actor"], versionIds: readonly string[], connection?: Context["connection"]): Promise<ResourceReference[]> {
      const refs = await references(actor, ["skills", "mcp", "knowledge"], versionIds, true, connection);
      return refs;
    },
    async dependencyImpact(actor: Context["actor"], kind: Kind, versionIds: readonly string[], proposed: ResourceImpactProposal,
      connection?: Context["connection"]): Promise<AgentDependencyImpact[]> {
      const versions = proposed.withdrawnVersionId ? versionIds.filter((id) => id === proposed.withdrawnVersionId) : versionIds;
      const refs = await references(actor, [kind === "skill" ? "skills" : kind], versions, false, connection);
      if (proposed.withdrawnVersionId) return refs.map((ref) => ({ ...ref, reason: "withdrawn" }));
      if (proposed.enabled === false) return refs.map((ref) => ({ ...ref, reason: "disabled" }));
      const allowed = proposed.organizationIds;
      if (!allowed || refs.length === 0) return [];
      const dependencies = resources[kind === "skill" ? "skills" : kind];
      if (!dependencies) return [];
      const ids = [...new Set(refs.flatMap(({ dependencyVersionIds }) => dependencyVersionIds))];
      const previous = new Map(await Promise.all(ids.map(async (id) => {
        if (kind === "knowledge" && resources.knowledge?.grantScope) {
          const scope = await resources.knowledge.grantScope(actor, id, connection);
          return [id, scope === undefined ? [] : scope] as const;
        }
        const publication = await dependencies.publishedVersion(id, connection);
        return [id, publication ? publication.resource.organizationIds : []] as const;
      })));
      const wasUniversal = (ref: AgentDependencyReference) => ref.dependencyVersionIds.some((id) => previous.get(id) === null);
      const needsDirectory = refs.some((ref) => ref.organizationIds === null && wasUniversal(ref));
      const directory = needsDirectory ? await resources.identity.directory?.organizations(actor) : undefined;
      const currentOrganizations = directory?.filter(({ active }) => active).map(({ id }) => id) ?? [];
      const retained = new Set(allowed);
      return refs.flatMap((ref) => {
        const before = ref.dependencyVersionIds.map((id) => previous.get(id));
        const scope = ref.organizationIds;
        const universal = wasUniversal(ref);
        const futureOrganizations = scope === null && universal;
        const previousIds = new Set(before.flatMap((ids) => ids ?? []));
        const previousScope = scope ?? (universal ? currentOrganizations : [...previousIds]);
        const affected = previousScope.filter((id) => !retained.has(id) && (universal || previousIds.has(id)));
        return affected.length || futureOrganizations ? [
          { ...ref, organizationIds: affected, reason: "organization", ...(futureOrganizations && { futureOrganizations }) },
        ] : [];
      });
    },
  };
}
