type Version = { id: string; number: number; withdrawnAt: string | null; definition?: { alias?: string } };
export type DependencyResource = { name: string; versions: Version[] };
export type AgentReferences = { model: string; skills?: string[]; mcp?: string[] };
type DependencyCatalog = {
  models?: DependencyResource[];
  skills?: DependencyResource[];
  mcp?: DependencyResource[];
  grantedAliases?: ReadonlySet<string>;
};

/** Returns organization-wide dependency failures. An unloaded catalog cannot establish a failure. */
export function findUnavailableDependencies(refs: AgentReferences, catalog: DependencyCatalog): string[] {
  const problems: string[] = [];
  const check = (kind: string, id: string, resources: DependencyResource[] | undefined, grants?: ReadonlySet<string>) => {
    if (!resources) return;
    for (const { name, versions } of resources) {
      const version = versions.find((item) => item.id === id);
      if (!version) continue;
      const label = `${kind}「${name} · v${version.number}」`;
      if (version.withdrawnAt) problems.push(label + "已下架");
      else if (grants && version.definition?.alias && !grants.has(version.definition.alias))
        problems.push(label + "的网关授权不可用");
      return;
    }
    problems.push(`引用的 ${kind} 版本不存在`);
  };
  check("模型", refs.model, catalog.models, catalog.grantedAliases);
  for (const id of refs.skills ?? []) check("Skill", id, catalog.skills);
  for (const id of refs.mcp ?? []) check("MCP", id, catalog.mcp);
  return problems;
}
