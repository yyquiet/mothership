import { createSystemPublications, PublicationError, systemPublicationTransaction, type SystemPublicationDependencies } from "@mothership/publications";
import { isSkillManifest, skillArtifactName, type SkillDefinition, type SkillManifest } from "../../contracts";
import type { SkillArtifacts } from "../repositories/artifacts";
import { materializeLegacySkill, verifySkillArtifact } from "./packages";

/** Checks the candidate package against both disk and the currently published definition. */
export function checkSkillPublication(artifacts: SkillArtifacts, definition: SkillManifest, key: string, current?: SkillDefinition) {
  if (current && isSkillManifest(current) && current.digest === definition.digest)
    throw new PublicationError(409, "草稿与当前版本相同", "SKILL_DRAFT_UNCHANGED");
  return verifySkillArtifact(artifacts, definition, key);
}

/** Owns the Skill publication and revalidates the immutable artifact at draft and release boundaries. */
export function createSkillPublications(deps: SystemPublicationDependencies, artifacts: SkillArtifacts) {
  /** Serializes orphan collection with draft promotion and all publication changes. */
  const reconcile = () => systemPublicationTransaction(deps.db, async connection => {
    const definitions = await store.storedDefinitions(connection);
    await artifacts.collect(new Set(definitions.filter(isSkillManifest).map(({ digest }) => digest)));
  });
  const store = createSystemPublications<SkillManifest, SkillDefinition>({
    ...deps, kind: "skill",
    async prepareDraft(input, { key, resourceId }) {
      const { staging, ...definition } = input as SkillManifest & { staging?: { uploadId: string; packageId: string } };
      if (staging) await artifacts.promote(staging.uploadId, staging.packageId, definition.digest);
      return verifySkillArtifact(artifacts, definition, skillArtifactName(key, resourceId));
    },
    copyVersionToDraft: ({ key, resourceId }, { definition }) => isSkillManifest(definition) ? definition : materializeLegacySkill(artifacts, definition, skillArtifactName(key, resourceId)),
    preparePublish: (definition, { key, resourceId, entry }) => checkSkillPublication(artifacts, definition, skillArtifactName(key, resourceId),
      entry?.versions.find(({ id }) => id === entry.currentVersionId)?.definition),
    afterDelete: reconcile,
  });
  return { ...store, reconcile };
}
