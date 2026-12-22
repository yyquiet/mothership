import { can } from "@mothership/authorization";
import { organizationImpact, type PublicationScope } from "@mothership/publications";
import type { createSystemPublications, ResourceScope, SystemPublicationContext, SystemPublicationDependencies } from "@mothership/publications";
import type { ResourceImpactProposal, ResourceReference, SystemResourceKind } from "@mothership/publications/contracts";
import { dependencyKinds, type AgentDefinition, type AgentDraft, type AgentDependencyImpact, type AgentDependencyReference, type DependencyKind } from "../../contracts";
import { presentAgentDefinition, resolveVisibleDependencies, type createAgentDependencyRules, type AgentResources } from "./dependencies";

export type AgentStore = ReturnType<typeof createSystemPublications<AgentDraft, AgentDefinition>>;
type Context = SystemPublicationContext<AgentDraft, AgentDefinition>;
type Kind = "skill" | "mcp" | "knowledge" | "extensionResource";

const versionReference = <Kind extends Exclude<SystemResourceKind, "plugin">>(kind: Kind, { resource, version }: { resource: { id: string }; version: { id: string } }) =>
  ({ kind, resourceId: resource.id, versionId: version.id });

/** Finds Agent publications still usable in the workspace and authorizes their exact dependency calls. */
export function createAgentRuntime(resources: AgentResources, store: Pick<AgentStore, "visible" | "publishedTo" | "authorizedVersions">) {
  const resolve = resolveVisibleDependencies(resources);
  const resolvePolicy = resolveVisibleDependencies(resources, true);
  type Publication = NonNullable<Awaited<ReturnType<AgentStore["visible"]>>>;
  async function authorizedCandidates(scope: ResourceScope, candidates: Publication[], localKnowledgePolicy = false, invokedExtension?: string) {
    const resolved = (await Promise.all(candidates.map(async entry => {
      const dependencies = await (localKnowledgePolicy ? resolvePolicy : resolve)(scope, entry.version.definition, invokedExtension);
      return dependencies ? { ...entry, ...dependencies } : null;
    }))).filter(row => row !== null);
    if (!resolved.length) return [];
    const checks = resolved.map(row => ({ row, references: [versionReference("agent", row),
      ...row.skills.map(item => versionReference("skill", item)), ...row.mcp.map(item => versionReference("mcp", item)),
      ...row.knowledge.map(item => versionReference("knowledge", item)),
      ...row.extensionResources.map(item => versionReference("extensionResource", item))] }));
    // All immutable pins and their Agents must still be granted in the same final publication snapshot.
    const ids = [...new Set(checks.flatMap(({ references }) => references.map(({ versionId }) => versionId)))];
    const snapshot = new Map((await store.authorizedVersions(scope, ids)).map(item => [item.versionId, item]));
    return checks.flatMap(({ row, references }) => {
      if (!references.every(({ versionId, resourceId, kind }) => {
        const active = snapshot.get(versionId);
        return active?.resourceId === resourceId && active.kind === kind;
      })) return [];
      const { currentVersionId } = snapshot.get(row.version.id)!;
      return [{ ...row, policyReferences: references, resource: { ...row.resource, currentVersionId } }];
    });
  }
  const permits = async (scope: ResourceScope, kind: DependencyKind, agentVersionId: string, versionId: string) => {
    const entry = await store.visible(scope, agentVersionId);
    return !!entry?.version.definition[kind]?.includes(versionId) &&
      (await authorizedCandidates(scope, [entry], kind === "knowledge", kind === "extensionResources" ? versionId : undefined)).length > 0;
  };
  async function roster(scope: ResourceScope) {
    const rows = await authorizedCandidates(scope, await store.publishedTo(scope));
    return rows.map(({ resource, version, skills, mcp, knowledge, extensionResources }) => ({ resource,
      version: { ...version, definition: presentAgentDefinition(version.definition) },
      current: resource.currentVersionId === version.id, skills, mcp, knowledge,
      ...(extensionResources.length ? { extensionResources } : {}) }));
  }

  return {
    roster,
    /** Includes all exact references checked by local policy so callers can revalidate a larger combined snapshot. */
    async policyVisible(scope: ResourceScope, versionId: string) {
      const entry = await store.visible(scope, versionId);
      return entry && (await authorizedCandidates(scope, [entry], true))[0] || null;
    },
    /** Intended for the scoped MCP proxy. A different Agent version cannot borrow this pin. */
    canUseMcp: (scope: ResourceScope, agentVersionId: string, mcpVersionId: string) => permits(scope, "mcp", agentVersionId, mcpVersionId),
    /** Only the selected binding can be invoked by this Agent; current library policy still applies. */
    canUseKnowledge: (scope: ResourceScope, agentVersionId: string, versionId: string) => permits(scope, "knowledge", agentVersionId, versionId),
    /** Checks the exact extension pin together with all other dependencies. */
    canUseExtensionResource: (scope: ResourceScope, agentVersionId: string, versionId: string) => permits(scope, "extensionResources", agentVersionId, versionId),
    /** Intended for artifact access identifying a specific Agent version. */
    canUseSkill: (scope: ResourceScope, agentVersionId: string, skillVersionId: string) => permits(scope, "skills", agentVersionId, skillVersionId),
    /** The runtime downloads an artifact once for all usable presets that pin its version. */
    async canUseSkillVersion(scope: ResourceScope, skillVersionId: string) {
      const candidates = (await store.publishedTo(scope)).filter(({ version }) => version.definition.skills?.includes(skillVersionId));
      return (await authorizedCandidates(scope, candidates)).length > 0;
    },
  };
}

/** Checks structural validity and reports coverage gaps for the Agent’s own pins. */
export function createAgentGrantReader(store: AgentStore, rules: ReturnType<typeof createAgentDependencyRules>) {
  return async (versionId: string, context: Pick<Context, "actor" | "connection" | "organizationIds" | "userIds">) => {
    const row = await store.publishedVersion(versionId, context.connection);
    if (!row) return null;
    const gaps = await rules.grantGaps({ ...context, versions: [row.version] });
    return { ...row, dependencyWarnings: gaps.map(gap => gap.message), dependencyGaps: gaps.map(({ name, number }) => ({ name, number })) };
  };
}

/** Reports which Agent drafts and available versions refer to the proposed dependency changes. */
export function createAgentImpact(resources: AgentResources & Pick<SystemPublicationDependencies, "identity">, store: AgentStore) {
  async function references(actor: Context["actor"], keys: DependencyKind[], versionIds: readonly string[],
    includeWithdrawn: boolean, connection?: Context["connection"]) {
    const targets = new Set(versionIds);
    const refs: AgentDependencyReference[] = [];
    if (!can(actor, "agent.read")) return refs;
    for (const entry of await store.list(actor, connection)) {
      for (const version of entry.versions) {
        if (!includeWithdrawn && version.withdrawnAt) continue;
        const ids = keys.flatMap((key) => (version.definition[key] ?? []).filter((id) => targets.has(id)));
        if (ids.length) refs.push({ agentId: entry.id, agentName: version.name, agentVersionId: version.id, agentVersionNumber: version.number,
          organizationIds: entry.organizationIds, ...(entry.userIds?.length && { userIds: entry.userIds }), dependencyVersionIds: ids });
      }
      const draft = entry.draft;
      const ids = keys.flatMap((key) => Object.values(draft?.definition.pins?.[key] ?? {}).filter((id) => targets.has(id)));
      if (draft && ids.length) refs.push({ agentId: entry.id, agentName: draft.name, agentVersionId: null, agentVersionNumber: null,
        organizationIds: entry.organizationIds, ...(entry.userIds?.length && { userIds: entry.userIds }), dependencyVersionIds: ids });
    }
    return refs;
  }
  return {
    /** Lists every persisted reference without applying the proposal's impact or policy filters. */
    async dependencyReferences(actor: Context["actor"], versionIds: readonly string[], connection?: Context["connection"]): Promise<ResourceReference[]> {
      return references(actor, dependencyKinds, versionIds, true, connection);
    },
    async dependencyImpact(actor: Context["actor"], kind: Kind, versionIds: readonly string[], proposed: ResourceImpactProposal,
      connection?: Context["connection"]): Promise<AgentDependencyImpact[]> {
      const versions = proposed.withdrawnVersionId ? versionIds.filter((id) => id === proposed.withdrawnVersionId) : versionIds;
      const key = kind === "skill" ? "skills" : kind === "extensionResource" ? "extensionResources" : kind;
      const refs = await references(actor, [key], versions, false, connection);
      if (proposed.withdrawnVersionId) return refs.map((ref) => ({ ...ref, reason: "withdrawn" }));
      if (proposed.enabled === false) return refs.map((ref) => ({ ...ref, reason: "disabled" }));
      const allowed = proposed.organizationIds;
      if (!allowed || refs.length === 0) return [];
      const dependencies = resources[key];
      if (!dependencies) return [];
      const ids = [...new Set(refs.flatMap(({ dependencyVersionIds }) => dependencyVersionIds))];
      const previous = new Map<string, PublicationScope>(await Promise.all(ids.map(async (id) => {
        if (kind === "knowledge" && resources.knowledge?.grantScope) {
          const scope = await resources.knowledge.grantScope(actor, id, connection);
          return [id, scope ?? { organizationIds: [] }] as const;
        }
        const publication = await dependencies.publishedVersion(id, connection);
        return [id, publication?.resource ?? { organizationIds: [] }] as const;
      })));
      return organizationImpact(refs, allowed, previous, async () =>
        (await resources.identity.directory?.organizations(actor))?.filter(row => row.active).map(row => row.id) ?? [], proposed.userIds);
    },
  };
}
