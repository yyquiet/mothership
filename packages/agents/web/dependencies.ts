import { translate, type MessageKey } from "@mothership/ui/i18n";
import type { OrganizationIds } from "@mothership/publications/contracts";
import { agentPins, dependencyKinds, type DependencyKind, selectionsFromVersionIds, type AgentDefinition, type AgentDraft, type AgentPins } from "../contracts";

export type DependencyVersion = {
  id: string; number: number; withdrawnAt: string | null;
  definition?: { type?: string; available?: boolean; format?: number; description?: string; transport?: string; url?: string; command?: string; files?: unknown[]; tools?: unknown[] };
};

/** Administrative resource information needed by the Agent editor. */
export type DependencyResource = {
  id: string; name: string; enabled: boolean; currentVersionId: string | null;
  organizationIds: OrganizationIds; userIds?: string[]; versions: DependencyVersion[];
  upstreamStatus?: "ready" | "missing" | "unavailable";
  maintenance?: boolean;
};
export type AgentDependencyCatalog = Partial<Record<DependencyKind, DependencyResource[]>>;
export { dependencyKinds, type DependencyKind };
export const dependencyLabels = {
  skills: "Skill", mcp: "MCP",
  get knowledge() { return translate("common.knowledgeBases"); },
  get extensionResources() { return translate("console.extensionResources"); },
};

/** Uses the current publication unless the user explicitly asks for a draft or historical version. */
export function preferredAgentVersion(entry: { currentVersionId: string | null; draft: object | null }, selection?: string) {
  return selection ?? entry.currentVersionId ?? (entry.draft ? "draft" : undefined);
}

/** Identifies the exact version and its parent resource from the administrative catalog. */
export function findVersion(resources: DependencyResource[], versionId: string) {
  for (const resource of resources) {
    const version = resource.versions.find(({ id }) => id === versionId);
    if (version) return { resource, version };
  }
}

/** Reports why a pinned version would fail the Agent's publication or authorization check. */
function dependencyIssue(resource: DependencyResource, version: DependencyVersion, grants: OrganizationIds, userIds?: string[]): MessageKey | undefined {
  if (version.withdrawnAt) return "common.withdrawn";
  if (version.definition?.available === false) return "agents.extensionDisabledOrIncompatible";
  if (!resource.enabled) return "common.disabled";
  if (resource.upstreamStatus === "missing") return "common.upstreamLibraryMissing";
  if (resource.upstreamStatus === "unavailable") return "agents.knowledgeServiceUnavailable";
  if (resource.maintenance) return "agents.maintenanceInProgress";
  if (version.definition?.transport === "unconfigured") return "agents.reconfigureAndRepublish";
  // Direct grants must also cover future memberships. Only universal access covers every user.
  if (uncoveredOrganizations(resource.organizationIds, grants) !== undefined ||
      (resource.organizationIds !== null && userIds?.some(id => !resource.userIds?.includes(id)))) return "agents.accessDoesNotCoverThisAgent";
}

export function dependencyProblem(resource: DependencyResource, version: DependencyVersion, grants: OrganizationIds, userIds?: string[]) {
  const key = dependencyIssue(resource, version, grants, userIds);
  return key && translate(key);
}

/** Identifies missing organization grants, including incomplete coverage of all organizations. */
export function uncoveredOrganizations(allowed: OrganizationIds, grants: OrganizationIds, current?: string[]): OrganizationIds | undefined {
  if (allowed === null) return undefined;
  if (grants === null) return current?.filter((id) => !allowed.includes(id)) ?? null;
  const missing = grants.filter((id) => !allowed.includes(id));
  return missing.length ? missing : undefined;
}

/** An unloaded catalog prevents verifying a linked resource of the corresponding kind. */
export function hasUnverifiedDependencies(refs: Pick<AgentDefinition, DependencyKind>, catalog: AgentDependencyCatalog) {
  return dependencyKinds.some((kind) => !!refs[kind]?.length && !catalog[kind]);
}

/** Returns known dependency failures without treating an unloaded catalog as an empty one. */
export function findUnavailableDependencies(refs: Pick<AgentDefinition, DependencyKind>, catalog: AgentDependencyCatalog, grants: OrganizationIds = [], userIds?: string[]) {
  return dependencyKinds.flatMap((kind) => {
    const resources = catalog[kind];
    if (!resources) return [];
    return (refs[kind] ?? []).flatMap((id) => {
      const name = dependencyLabels[kind], match = findVersion(resources, id);
      if (!match) return [translate("agents.referencedVersionMissing", { name })];
      const { resource, version } = match;
      const reason = dependencyIssue(resource, version, grants, userIds);
      if (!reason) return [];
      const params = { kind: name, name: resource.name, version: version.number };
      return [reason === "agents.accessDoesNotCoverThisAgent"
        ? translate("agents.dependencyAccess", params)
        : translate("agents.dependencyIssue", { ...params, reason: translate(reason) })];
    });
  });
}

/** Converts a published snapshot to form selections while retaining every known historical pin. */
export function toAgentDraft(definition: AgentDefinition, catalog: AgentDependencyCatalog): AgentDraft {
  const reverse = (kind: DependencyKind) => selectionsFromVersionIds(definition[kind] ?? [], catalog[kind] ?? []);
  const pins = agentPins(dependencyKinds.map(reverse));
  const { skills, mcp, knowledge, extensionResources } = pins;
  return { description: definition.description, instructions: definition.instructions,
    skills: Object.keys(skills), mcp: Object.keys(mcp),
    ...(knowledge && { knowledge: Object.keys(knowledge) }),
    ...(extensionResources && { extensionResources: Object.keys(extensionResources) }), pins };
}

/** Looks up the explicitly published current version, including a withdrawn current version. */
export function currentDependency(resource: DependencyResource) {
  return resource.versions.find(({ id }) => id === resource.currentVersionId);
}

/** Returns the resource's current version only when it is a usable, newer publication. */
export function dependencySuccessor(resource: DependencyResource, pinned: string) {
  const old = resource.versions.find(({ id }) => id === pinned);
  const current = currentDependency(resource);
  if (old && current && current.number > old.number && !dependencyProblem(resource, current, [])) return current;
}

/** Returns the exact dependency changes for an explicit update. */
export function dependencyUpdates(pins: AgentDraft["pins"], catalog: AgentDependencyCatalog) {
  return dependencyKinds.flatMap((kind) => (catalog[kind] ?? []).flatMap((resource) => {
    const pinned = pins?.[kind]?.[resource.id];
    const next = pinned && dependencySuccessor(resource, pinned);
    return next ? [{ kind, resourceId: resource.id, versionId: next.id }] : [];
  }));
}

/** Converts the selections to pins for a saved draft, retaining newly selected links to current resources. */
export function selectedAgentPins(definition: Pick<AgentDraft, DependencyKind>, existing: AgentDraft["pins"], catalog: AgentDependencyCatalog): AgentPins {
  const pin = (kind: DependencyKind) => Object.fromEntries((definition[kind] ?? []).flatMap((id) => {
    const resource = catalog[kind]?.find((item) => item.id === id);
    const versionId = existing?.[kind]?.[id] ?? resource?.currentVersionId;
    return versionId ? [[id, versionId]] : [];
  }));
  return agentPins(dependencyKinds.map(pin));
}
