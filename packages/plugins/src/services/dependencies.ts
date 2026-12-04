import { PublicationError, type SystemPublicationContext, type ResourceScope } from "@mothership/publications";
import type { PluginDefinition, PluginDependency } from "../../contracts";
type Context = SystemPublicationContext<PluginDefinition>;
type Pin = { resource: { id: string; organizationIds: string[] | null }; version: { id: string } };
type GrantContext = Pick<Context, "actor" | "connection" | "organizationIds">;
type DependencySource = {
  publishedVersion(versionId: string, connection: Context["connection"]): Promise<Pin | null>;
  /** Persisted grants for impact previews when content is under maintenance. */
  grantScope?(
    actor: Context["actor"],
    versionId: string,
    connection: Context["connection"],
  ): Promise<string[] | null | undefined>;
  visible(scope: ResourceScope, versionId: string): Promise<(Pin & { policyReferences?: PluginDependency[] }) | null>;
};
/** The Agent owner resolves its transitive pins for both administrative grants and the final runtime snapshot. */
export type PluginDependencies = Record<Exclude<PluginDependency["kind"], "agent">, DependencySource> & {
  agent: Omit<DependencySource, "visible"> & {
    publishedForGrant(versionId: string, context: GrantContext): Promise<Pin | null>;
    visible(scope: ResourceScope, versionId: string): Promise<(Pin & { policyReferences: PluginDependency[] }) | null>;
  };
};

/** Checks the exact candidate or all retained versions before widening resource access. */
export async function validatePluginGrants(context: Context, sources?: PluginDependencies) {
  const { operation, organizationIds, connection } = context;
  if (operation === "organizations" && organizationIds?.length === 0) return;
  const versions =
    operation === "publish"
      ? context.versions.slice(0, 1)
      : operation === "restore"
        ? context.versions.filter((v) => v.id === context.versionId)
        : context.versions;
  for (const { definition } of versions)
    for (const dep of definition.dependencies) {
      if (!sources) throw new PublicationError(503, "Dependency catalog unavailable");
      const pin =
        dep.kind === "agent"
          ? await sources.agent.publishedForGrant(dep.versionId, { actor: context.actor, connection, organizationIds })
          : await sources[dep.kind].publishedVersion(dep.versionId, connection);
      const grants = pin?.resource.organizationIds;
      if (
        !pin ||
        pin.resource.id !== dep.resourceId ||
        pin.version.id !== dep.versionId ||
        (grants && (organizationIds === null || organizationIds.some((id) => !grants.includes(id))))
      )
        throw new PublicationError(422, "固定依赖版本不可用或组织授权范围不足");
    }
}
