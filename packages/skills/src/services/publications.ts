import { createSystemPublications, PublicationError, type SystemPublicationDependencies } from "@mothership/publications";
import { isSkillManifest, skillArtifactName, type SkillDefinition, type SkillManifest } from "../../contracts";
import type { SkillArtifacts } from "../repositories/artifacts";
import { materializeLegacySkill, verifySkillArtifact } from "./packages";

/** Checks the candidate package against both disk and the currently published definition. */
export function checkSkillPublication(artifacts: SkillArtifacts, definition: SkillManifest, key: string, current?: SkillDefinition) {
  if (current && isSkillManifest(current) && current.digest === definition.digest)
    throw new PublicationError(409, "草稿与当前版本相同");
  return verifySkillArtifact(artifacts, definition, key);
}

/** Owns the Skill publication and revalidates the immutable artifact at draft and release boundaries. */
export function createSkillPublications(deps: SystemPublicationDependencies, artifacts: SkillArtifacts) {
  return createSystemPublications<SkillManifest, SkillDefinition>({
    ...deps, kind: "skill",
    prepareDraft: (definition, { key, resourceId }) => verifySkillArtifact(artifacts, definition, skillArtifactName(key, resourceId)),
    copyVersionToDraft: ({ key, resourceId }, { definition }) => isSkillManifest(definition) ? definition : materializeLegacySkill(artifacts, definition, skillArtifactName(key, resourceId)),
    preparePublish: (definition, { key, resourceId, entry }) => checkSkillPublication(artifacts, definition, skillArtifactName(key, resourceId),
      entry?.versions.find(({ id }) => id === entry.currentVersionId)?.definition),
  });
}
