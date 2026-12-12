import type { OrganizationIds } from "@mothership/publications/contracts";
import { selectionsFromVersionIds, type AgentDefinition, type AgentDraft, type AgentPins } from "../contracts";

export type DependencyVersion = {
  id: string; number: number; withdrawnAt: string | null;
  definition?: { format?: number; description?: string; transport?: string; url?: string; command?: string; files?: unknown[]; tools?: unknown[] };
};

/** Administrative resource information needed by the Agent editor. */
export type DependencyResource = {
  id: string; name: string; enabled: boolean; currentVersionId: string | null;
  organizationIds: OrganizationIds; userIds?: string[]; versions: DependencyVersion[];
  upstreamStatus?: "ready" | "missing" | "unavailable";
  maintenance?: boolean;
};
export type AgentDependencyCatalog = { skills?: DependencyResource[]; mcp?: DependencyResource[]; knowledge?: DependencyResource[] };
export const dependencyLabels = { skills: "Skill", mcp: "MCP", knowledge: "知识库" } as const;
export type DependencyKind = keyof typeof dependencyLabels;
export const dependencyKinds = Object.keys(dependencyLabels) as DependencyKind[];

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
export function dependencyProblem(resource: DependencyResource, version: DependencyVersion, grants: OrganizationIds) {
  if (version.withdrawnAt) return "已撤回";
  if (!resource.enabled) return "已停用";
  if (resource.upstreamStatus === "missing") return "上游库不存在";
  if (resource.upstreamStatus === "unavailable") return "知识服务不可用";
  if (resource.maintenance) return "资料维护中";
  if (version.definition?.transport === "unconfigured") return "需要重新配置并发布";
  if (uncoveredOrganizations(resource.organizationIds, grants) !== undefined) return "的授权未覆盖 Agent";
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
export function findUnavailableDependencies(refs: Pick<AgentDefinition, DependencyKind>, catalog: AgentDependencyCatalog, grants: OrganizationIds = []) {
  return dependencyKinds.flatMap((kind) => {
    const resources = catalog[kind];
    if (!resources) return [];
    return (refs[kind] ?? []).flatMap((id) => {
      const name = dependencyLabels[kind], match = findVersion(resources, id);
      if (!match) return [`引用的 ${name} 版本不存在`];
      const { resource, version } = match;
      const problem = dependencyProblem(resource, version, grants);
      return problem ? [`${name}「${resource.name} · v${version.number}」${problem}`] : [];
    });
  });
}

/** Converts a published snapshot to form selections while retaining every known historical pin. */
export function toAgentDraft(definition: AgentDefinition, catalog: AgentDependencyCatalog): AgentDraft {
  const reverse = (kind: DependencyKind) => selectionsFromVersionIds(definition[kind] ?? [], catalog[kind] ?? []);
  const skills = reverse("skills"), mcp = reverse("mcp"), knowledge = reverse("knowledge");
  return { description: definition.description, instructions: definition.instructions,
    skills: Object.keys(skills), mcp: Object.keys(mcp),
    ...(Object.keys(knowledge).length ? { knowledge: Object.keys(knowledge) } : {}),
    pins: { skills, mcp, ...(Object.keys(knowledge).length ? { knowledge } : {}) } };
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
  const knowledge = pin("knowledge");
  return { skills: pin("skills"), mcp: pin("mcp"), ...(Object.keys(knowledge).length ? { knowledge } : {}) };
}
