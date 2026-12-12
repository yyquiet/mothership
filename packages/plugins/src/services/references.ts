import {
  organizationImpact,
  type PublicationScope,
  type SystemPublicationContext,
  type SystemPublicationDependencies,
} from "@mothership/publications";
import { can } from "@mothership/authorization";
import type { PluginReferenceFields, ResourceImpactProposal } from "@mothership/publications/contracts";
import type { PluginDefinition, PluginDependency } from "../../contracts";
import type { publicationStore } from "./publication-store";
import type { PluginDependencies } from "./dependencies";
type Context = SystemPublicationContext<PluginDefinition>;
type Ref = PluginReferenceFields & PublicationScope & { dependencyVersionIds: string[] };
/** Administrators can inspect immutable plugin pins without granting access or revealing package bytes. */
export function pluginReferences(
  store: ReturnType<typeof publicationStore>,
  options: SystemPublicationDependencies & { sources?: PluginDependencies },
) {
  async function references(
    actor: Context["actor"],
    ids: readonly string[],
    connection?: Context["connection"],
    activeKind?: PluginDependency["kind"],
  ) {
    const targets = new Set(ids),
      refs: Ref[] = [];
    if (!can(actor, "plugin.read")) return refs;
    for (const entry of await store.list(actor, connection))
      for (const version of entry.versions) {
        if (activeKind && (!entry.enabled || version.withdrawnAt || (entry.organizationIds?.length === 0 && !entry.userIds?.length))) continue;
        const matched = version.definition.dependencies.filter(
          (d) => (!activeKind || d.kind === activeKind) && targets.has(d.versionId),
        );
        if (matched.length)
          refs.push({
            kind: "plugin",
            resourceId: entry.id,
            resourceName: version.name,
            versionId: version.id,
            versionNumber: version.number,
            organizationIds: entry.organizationIds,
            ...(entry.userIds?.length && { userIds: entry.userIds }),
            dependencyVersionIds: matched.map((d) => d.versionId),
          });
      }
    return refs;
  }
  return {
    dependencyReferences: references,
    async dependencyImpact(
      actor: Context["actor"],
      kind: PluginDependency["kind"],
      ids: readonly string[],
      proposal: ResourceImpactProposal,
      connection = options.db,
    ) {
      const targets = proposal.withdrawnVersionId ? ids.filter((id) => id === proposal.withdrawnVersionId) : ids;
      const refs = await references(actor, targets, connection, kind);
      if (proposal.withdrawnVersionId) return refs.map((ref) => ({ ...ref, reason: "withdrawn" as const }));
      if (proposal.enabled === false) return refs.map((ref) => ({ ...ref, reason: "disabled" as const }));
      if (!proposal.organizationIds || !refs.length) return [];
      if (!options.sources) throw new Error("Dependency catalog unavailable");
      const source = options.sources[kind];
      const previous = new Map<string, PublicationScope>(
        await Promise.all(
          [...new Set(refs.flatMap((ref) => ref.dependencyVersionIds))].map(async (id) => {
            if (source.grantScope) {
              const scope = await source.grantScope(actor, id, connection);
              return [id, scope ?? { organizationIds: [] }] as const;
            }
            const row = await source.publishedVersion(id, connection);
            return [id, row?.resource ?? { organizationIds: [] }] as const;
          }),
        ),
      );
      return organizationImpact(
        refs,
        proposal.organizationIds,
        previous,
        async () =>
          (await options.identity.directory?.organizations(actor))?.filter((row) => row.active).map((row) => row.id) ??
          [],
        proposal.userIds,
      );
    },
  };
}
