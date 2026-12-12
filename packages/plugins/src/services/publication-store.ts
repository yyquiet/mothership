import { createSystemPublications, type SystemPublicationDependencies } from "@mothership/publications";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginDefinition } from "../../contracts";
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
      if (
        context.entry?.versions.some(
          (v) =>
            comparePluginVersions(definition.packageVersion, v.definition.packageVersion) <= 0 ||
            definition.sha256 === v.definition.sha256,
        )
      )
        throw new SubmissionError(409, "version-not-new");
      return definition;
    },
  });
}
