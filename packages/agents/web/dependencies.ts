import type { OrganizationIds } from "@mothership/publications/contracts";
import type { AgentDefinition, AgentDraft } from "../contracts";

type DependencyVersion = {
  id: string; number: number; withdrawnAt: string | null;
  definition?: { description?: string; transport?: string; url?: string; command?: string };
};

/** Administrative resource information needed by the Agent editor. */
export type DependencyResource = {
  id: string; name: string; enabled: boolean; currentVersionId: string | null;
  organizationIds: OrganizationIds; versions: DependencyVersion[];
};
export type AgentDependencyCatalog = { skills?: DependencyResource[]; mcp?: DependencyResource[] };
export const dependencyLabels = { skills: "Skill", mcp: "MCP" } as const;
export type DependencyKind = keyof typeof dependencyLabels;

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
  if (version.definition?.transport === "unconfigured") return "需要重新配置并发布";
  const allowed = resource.organizationIds;
  if (allowed !== null && (grants === null || grants.some((id) => !allowed.includes(id)))) {
    return "的授权未覆盖 Agent";
  }
}

/** Returns known dependency failures without treating an unloaded catalog as an empty one. */
export function findUnavailableDependencies(refs: Pick<AgentDefinition, DependencyKind>, catalog: AgentDependencyCatalog, grants: OrganizationIds = []) {
  return (Object.keys(dependencyLabels) as DependencyKind[]).flatMap((kind) => {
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
  const reverse = (kind: DependencyKind) => Object.fromEntries((definition[kind] ?? []).flatMap((id) => {
    const match = findVersion(catalog[kind] ?? [], id);
    return match ? [[match.resource.id, id]] : [];
  }));
  const skills = reverse("skills"), mcp = reverse("mcp");
  return { description: definition.description, instructions: definition.instructions,
    skills: Object.keys(skills), mcp: Object.keys(mcp), pins: { skills, mcp } };
}

/** Looks up the explicitly published current version, including a withdrawn current version. */
export function currentDependency(resource: DependencyResource) {
  return resource.versions.find(({ id }) => id === resource.currentVersionId);
}

/** Returns names of selected versions that have a usable successor. */
export function dependencyUpdates(pins: AgentDraft["pins"], catalog: AgentDependencyCatalog) {
  return (Object.keys(dependencyLabels) as DependencyKind[]).flatMap((kind) => (catalog[kind] ?? []).flatMap((resource) => {
    const pinned = pins?.[kind][resource.id], current = currentDependency(resource);
    const old = resource.versions.find(({ id }) => id === pinned);
    return old && current && current.id !== old.id && !dependencyProblem(resource, current, [])
      ? [`${dependencyLabels[kind]}「${resource.name}」v${old.number} → v${current.number}`] : [];
  }));
}
