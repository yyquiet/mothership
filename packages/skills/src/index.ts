import { publicationRoutes, type PublicationDependencies } from "@mothership/publications";
import { skillSchema } from "./routes/definition";
import { prepareSkillDefinition } from "./services/definition";

export type { SkillDefinition } from "./definition";
export { validateSkill } from "./services/definition";

/** Publishes text-only, versioned Skill bundles to authorized workspace manifests. */
export function createSkillsModule(deps: PublicationDependencies) {
  const { plugin, store } = publicationRoutes({
    ...deps, kind: "skill", path: "/api/organizations/:organizationId/skills", schema: skillSchema,
    prepare: prepareSkillDefinition,
  });
  return { plugin, current: store.current, visible: store.visible, published: store.published };
}
