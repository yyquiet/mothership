import { hasGrantGap, type PublicationScope, PublicationError, type SystemPublicationContext, type ResourceScope } from "@mothership/publications";
import type { PluginDefinition, PluginDependency, PluginGrantGap } from "../../contracts";
/** Agent pins also include control-plane tools that native plugin manifests cannot select directly. */
export type PolicyReference = PluginDependency | { kind: "extensionResource"; resourceId: string; versionId: string };
type Context = SystemPublicationContext<PluginDefinition>;
type Pin = { resource: PublicationScope & { id: string }; version: { id: string }; dependencyWarnings?: string[]; dependencyGaps?: { name: string; number: number }[] };
type GrantContext = Pick<Context, "actor" | "connection" | "organizationIds" | "userIds">;
type DependencySource = {
  publishedVersion(versionId: string, connection: Context["connection"]): Promise<Pin | null>;
  /** Persisted grants for impact previews when content is under maintenance. */
  grantScope?(
    actor: Context["actor"],
    versionId: string,
    connection: Context["connection"],
  ): Promise<PublicationScope | undefined>;
  visible(scope: ResourceScope, versionId: string): Promise<(Pin & { policyReferences?: PluginDependency[] }) | null>;
};
/** The Agent owner resolves its transitive pins for both administrative grants and the final runtime snapshot. */
export type PluginDependencies = Record<Exclude<PluginDependency["kind"], "agent">, DependencySource> & {
  agent: Omit<DependencySource, "visible"> & {
    publishedForGrant(versionId: string, context: GrantContext): Promise<Pin | null>;
    visible(scope: ResourceScope, versionId: string): Promise<(Pin & { policyReferences: PolicyReference[] }) | null>;
  };
};

/** Checks the exact candidate or all retained versions before widening resource access. */
export async function validatePluginGrants(context: Context, sources?: PluginDependencies) {
  const { operation, organizationIds } = context;
  if (operation === "organizations" && organizationIds?.length === 0 && !context.userIds?.length) return [];
  const versions =
    operation === "publish"
      ? context.versions.slice(0, 1)
      : operation === "restore"
        ? context.versions.filter((v) => v.id === context.versionId)
        : context.versions;
  return checkDependencies(context, versions.flatMap(({ definition }) => definition.dependencies), sources);
}

/** A pending submission is checked against the resource's existing audience before approval. */
export async function checkDependencies(context: GrantContext, dependencies: PluginDependency[], sources?: PluginDependencies) {
  return (await dependencyPreview(context, dependencies, sources)).dependencyWarnings;
}

/** Keep legacy descriptions and structured labels together through deduplication. */
export async function dependencyPreview(context: GrantContext, dependencies: PluginDependency[], sources?: PluginDependencies) {
  const warnings = new Map<string, PluginGrantGap | null>();
  for (const dep of dependencies) {
    if (!sources) throw new PublicationError(503, "Dependency catalog unavailable", "DEPENDENCY_SERVICE_UNAVAILABLE");
    const pin = dep.kind === "agent"
      ? await sources.agent.publishedForGrant(dep.versionId, context)
      : await sources[dep.kind].publishedVersion(dep.versionId, context.connection);
    if (!pin || pin.resource.id !== dep.resourceId || pin.version.id !== dep.versionId)
      throw new PublicationError(422, "固定依赖版本不可用", "PLUGIN_DEPENDENCY_UNAVAILABLE");
    if (hasGrantGap(context, pin.resource))
      warnings.set("依赖 " + dep.kind + "（" + dep.versionId + "）未覆盖全部受众，缺少授权的成员无法使用该版本。",
        { kind: dep.kind, versionId: dep.versionId });
    pin.dependencyWarnings?.forEach((warning, index) => warnings.set(warning, pin.dependencyGaps?.[index] ?? warnings.get(warning) ?? null));
  }
  return { dependencyWarnings: [...warnings.keys()], ...(warnings.size && { dependencyGaps: [...warnings.values()] }) };
}
