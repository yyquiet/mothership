import { Elysia } from "elysia";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ObjectStore } from "@mothership/oss";
import type { PluginWorkspaceIdentity } from "../contracts";
import { submissionRepository } from "./repositories/submissions";
import { adminSubmissionRoutes, type PluginActorLookup } from "./routes/admin";
import { browserRoutes } from "./routes/browser";
import { uploadRoutes } from "./routes/runtime";
import type { PluginCompatibility } from "./services/inspection-types";
import { submissionService } from "./services/submissions";
import type { PluginUploadProof } from "./services/submission-types";
import { uploadService } from "./services/uploads";

export { defaultArchiveLimits, inspectPluginArchive } from "./services/archive";
export { PluginInspectionError } from "./services/inspection-types";
export type { ArchiveLimits, InspectionOptions, PluginCompatibility } from "./services/inspection-types";
export type { PluginBrowserHandler, PluginUploadProof } from "./services/submission-types";

/** Wires author submissions to private storage and explicitly injected identity boundaries. */
export function createPluginsModule(options: {
  db: PostgresJsDatabase;
  objectStore: ObjectStore | null;
  compatibility: PluginCompatibility;
  actor: PluginActorLookup;
  verifyUploadProof(binding: PluginUploadProof): Promise<boolean>;
  resolveRuntime(request: Request): Promise<PluginWorkspaceIdentity | null>;
}) {
  const repo = submissionRepository(options.db);
  const submissions = submissionService(repo);
  const uploads = uploadService(repo, options.objectStore, options.compatibility, options.verifyUploadProof);
  return {
    browser: browserRoutes(uploads, submissions),
    plugin: new Elysia({ name: "mothership.plugins" })
      .use(uploadRoutes(uploads))
      .use(adminSubmissionRoutes(submissions, options.actor)),
  };
}
