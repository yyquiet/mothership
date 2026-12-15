import { createSystemPublications, type SystemPublicationContext, type SystemPublicationDependencies } from "@mothership/publications";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginDefinition, PluginSubmission } from "../../contracts";
import { comparePluginVersions } from "./version";
import { SubmissionError } from "./submission-types";
import { validatePluginGrants, type PluginDependencies } from "./dependencies";

/** Withdrawn versions retain both their SemVer precedence and immutable byte identity. */
export function publicationStore(
  connection: PostgresJsDatabase,
  identity: SystemPublicationDependencies["identity"],
  sources?: PluginDependencies,
) {
  return createSystemPublications<PluginDefinition>({
    db: connection,
    identity,
    kind: "plugin",
    initiallyDisabled: true,
    validateOrganizations: (context) => validatePluginGrants(context, sources),
    preparePublish(definition, context) {
      checkNewVersion(definition, context.entry?.versions ?? []);
      return definition;
    },
  });
}

/** Preview and commit reject the same superseded versions, including withdrawn releases. */
export function checkNewVersion(definition: PluginDefinition, versions: { definition: PluginDefinition }[]) {
  if (versions.some(({ definition: prior }) =>
    comparePluginVersions(definition.packageVersion, prior.packageVersion) <= 0 || definition.sha256 === prior.sha256))
    throw new SubmissionError(409, "version-not-new");
}

/** Stages a checked snapshot inside its publication transaction; first publication becomes disabled before the transaction commits. */
export async function preparePublicationDraft(
  store: ReturnType<typeof publicationStore>,
  actor: SystemPublicationContext<PluginDefinition>["actor"],
  submission: Pick<PluginSubmission, "id" | "resourceId" | "name" | "definition">,
  revision: number | null,
) {
  const { resourceId, name, definition } = submission;
  if (resourceId) {
    if (revision === null) throw new SubmissionError(409, "resource-revision-changed");
    return store.saveDraft(actor, resourceId, { name, definition, revision });
  }
  if (revision !== null) throw new SubmissionError(409, "resource-revision-changed");
  // Scoped npm names may exceed the system key length or contain '/' and '@'.
  return store.create(actor, { key: submission.id, name, definition });
}
