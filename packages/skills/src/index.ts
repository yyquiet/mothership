import { createSystemPublicationRoutes, type ResourceAccess, type ResourceScope, type SystemPublicationContext,
  type SystemPublicationDependencies } from "@mothership/publications";
import type { ResourceDependencyImpact, ResourceImpactProposal, ResourceReference } from "@mothership/publications/contracts";
import { Elysia, t } from "elysia";
import type { SkillManifest } from "../contracts";
import { createSkillArtifacts } from "./repositories/artifacts";
import { createSkillPackageRoutes } from "./routes/packages";
import { createSkillPackages } from "./services/packages";
import { createSkillPreview } from "./services/preview";
import { createSkillPublications } from "./services/publications";

export type { LegacySkillDefinition, SkillDefinition, SkillFile, SkillManifest } from "../contracts";
export { isSkillManifest } from "../contracts";
export { skillVersionFiles, type SkillPreview } from "./services/preview";

/** Skill storage and credential verification are supplied by the host application. */
export type SkillsDependencies = SystemPublicationDependencies & {
  artifactRoot?: string;
  access?: ResourceAccess;
  allowRuntimeVersion?: (scope: ResourceScope, versionId: string) => Promise<boolean>;
  dependencyImpact?: (actor: SystemPublicationContext<SkillManifest>["actor"], versionIds: readonly string[],
    proposed: ResourceImpactProposal, connection?: SystemPublicationContext<SkillManifest>["connection"]) => Promise<ResourceDependencyImpact[]>;
  dependencyReferences?: (actor: SystemPublicationContext<SkillManifest>["actor"], versionIds: readonly string[],
    connection?: SystemPublicationContext<SkillManifest>["connection"]) => Promise<ResourceReference[]>;
};

/** Assembles import, version administration, and authorized package distribution. */
export function createSkillsModule(deps: SkillsDependencies) {
  const artifacts = createSkillArtifacts(deps.artifactRoot ?? process.env.MOTHERSHIP_SKILL_ARTIFACT_DIR ?? "./data/skills");
  const store = createSkillPublications(deps, artifacts);
  const publication = createSystemPublicationRoutes({
    identity: deps.identity, kind: "skill", path: "/api/skills", schema: t.Unsafe<SkillManifest>({}),
    store, draftWrites: false,
  });
  const packages = createSkillPackages(store, artifacts);
  const plugin = new Elysia({ name: "mothership.skills" })
    .use(createSkillPackageRoutes({ ...deps, store, artifacts, packages }))
    .use(publication);
  return { plugin, list: store.list, get: store.get, reconcile: store.reconcile,
    current: store.current, visible: store.visible, currentVersion: store.currentVersion, publishedVersion: store.publishedVersion,
    publishedForResource: store.publishedForResource, publishedTo: store.publishedTo,
    previewVersion: createSkillPreview(store, artifacts, deps.allowRuntimeVersion),
  };
}
export { skillErrorCodes } from "./errors";
