import { createSystemPublications, PublicationError, type SystemPublicationDependencies } from "@mothership/publications";
import { isSkillManifest, type SkillDefinition, type SkillManifest } from "../../contracts";
import type { SkillArtifacts } from "../repositories/artifacts";
import { verifySkillArtifact } from "./packages";

/** Owns the Skill publication and revalidates the immutable artifact at draft and release boundaries. */
export function createSkillPublications(deps: SystemPublicationDependencies, artifacts: SkillArtifacts) {
  return createSystemPublications<SkillManifest, SkillDefinition>({
    ...deps, kind: "skill",
    prepareDraft: (definition, { key }) => verifySkillArtifact(artifacts, definition, key),
    preparePublish: (definition, { key, entry }) => {
      const current = entry?.versions.find(({ id }) => id === entry.currentVersionId)?.definition;
      if (current && isSkillManifest(current) && current.digest === definition.digest)
        throw new PublicationError(409, "草稿与当前版本相同");
      return verifySkillArtifact(artifacts, definition, key);
    },
  });
}
