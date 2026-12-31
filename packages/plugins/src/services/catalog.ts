import type { SystemPublication } from "@mothership/publications/contracts";
import type {
  PluginCatalogVersion,
  PluginDefinition,
  PluginPolicyReply,
  PluginWorkspaceIdentity,
} from "../../contracts";
import type { PluginDependencies, PolicyReference } from "./dependencies";
import type { publicationStore } from "./publication-store";
import type { submissionRepository } from "../repositories/submissions";
import { SubmissionError } from "./submission-types";

type Published = SystemPublication<PluginDefinition, Date>;
type Reason = PluginPolicyReply["items"][number]["reason"];
/** Excludes organization grants, raw draft data and storage location from member history. */
function metadata({ resource, version }: Published): PluginCatalogVersion {
  const { definition, number, name, notes, publishedAt, withdrawnAt } = version;
  return {
    resourceId: resource.id,
    versionId: version.id,
    current: resource.currentVersionId === version.id,
    forceInstall: resource.forceInstall === true,
    number,
    name,
    notes,
    packageName: definition.packageName,
    packageVersion: definition.packageVersion,
    publishedAt: publishedAt.toISOString(),
    withdrawnAt: withdrawnAt?.toISOString() ?? null,
  };
}

/** One decision path for exact downloads, catalog entries and policy reconciliation. */
export function catalogService(
  store: ReturnType<typeof publicationStore>,
  repo: ReturnType<typeof submissionRepository>,
  sources?: PluginDependencies,
) {
  async function assess(
    scope: PluginWorkspaceIdentity,
    resourceId: string,
    versionId: string,
    strictBinding = true,
  ): Promise<{ reason: Reason; row?: Published; pins?: PolicyReference[] }> {
    const row = await store.visible(scope, versionId);
    if (!row || row.resource.id !== resourceId) {
      if (!strictBinding) return { reason: "unavailable" };
      const owner = await store.versionOwner(versionId);
      if (owner !== resourceId) {
        if (owner) throw new SubmissionError(422, "version-binding-mismatch");
        return { reason: "unavailable" };
      }
      const enabled = await store.publishedVersion(versionId);
      return { reason: enabled ? "organization" : "unavailable" };
    }
    const def = row.version.definition;
    const artifact = await repo.artifact(def.artifactId);
    if (artifact?.status !== "ready" || artifact.sha256 !== def.sha256 || artifact.size !== def.size)
      return { reason: "unavailable" };
    const indirect: PolicyReference[] = [];
    for (const dep of def.dependencies) {
      if (!sources) throw new SubmissionError(503, "dependency-service-unavailable");
      const ref = await sources[dep.kind].visible(scope, dep.versionId);
      if (!ref || ref.resource.id !== dep.resourceId || ref.version.id !== dep.versionId)
        return { reason: "dependency" };
      if (ref.policyReferences) indirect.push(...ref.policyReferences);
    }
    if (def.dependencies.length) {
      // Finish cross-domain reads against one authorization snapshot so revoked pins cannot be combined.
      const refs = [{ kind: "plugin", resourceId, versionId }, ...def.dependencies, ...indirect];
      const grants = new Map(
        (await store.authorizedVersions(scope, [...new Set(refs.map((ref) => ref.versionId))])).map((grant) => [
          grant.versionId,
          grant,
        ]),
      );
      if (
        refs.some(
          (ref) =>
            grants.get(ref.versionId)?.resourceId !== ref.resourceId || grants.get(ref.versionId)?.kind !== ref.kind,
        )
      )
        return { reason: "dependency" };
    }
    return { reason: "allowed", row, pins: [...def.dependencies, ...indirect] };
  }
  async function exact(scope: PluginWorkspaceIdentity, resourceId: string, versionId: string) {
    // Reads only disclose visible, correctly bound pairs. Policy has a strict invalid-binding error instead.
    const { row } = await assess(scope, resourceId, versionId, false);
    if (!row) throw new SubmissionError(404, "version-unavailable");
    return { ...metadata(row), definition: row.version.definition };
  }
  return {
    assess,
    exact,
    async current(scope: PluginWorkspaceIdentity, requiredOnly = false) {
      const entries = [];
      for (const row of await store.current(scope, requiredOnly)) {
        const { row: visible } = await assess(scope, row.resource.id, row.version.id);
        // 复核期间可能已发布新版、撤权或关闭默认安装，不使用首轮查询的旧快照。
        if (visible && visible.resource.currentVersionId === visible.version.id && (!requiredOnly || visible.resource.forceInstall))
          entries.push({ ...metadata(visible), definition: visible.version.definition });
      }
      return entries;
    },
    async history(scope: PluginWorkspaceIdentity, resourceId: string) {
      const rows = await store.visibleHistory(scope, resourceId);
      if (!rows.length) throw new SubmissionError(404, "resource-unavailable");
      const history = [];
      for (const row of rows)
        history.push({
          ...metadata(row),
          reason: row.version.withdrawnAt
            ? ("withdrawn" as const)
            : (await assess(scope, resourceId, row.version.id)).reason,
        });
      return history;
    },
  };
}
