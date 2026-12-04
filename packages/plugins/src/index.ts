import type { SystemPublicationDependencies } from "@mothership/publications";
import { Elysia } from "elysia";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ObjectStore } from "@mothership/oss";
import type { PluginWorkspaceIdentity } from "../contracts";
import { submissionRepository } from "./repositories/submissions";
import { adminSubmissionRoutes } from "./routes/admin";
import { browserRoutes } from "./routes/browser";
import { uploadRoutes } from "./routes/runtime";
import type { PluginCompatibility } from "./services/inspection-types";
import { reviewService } from "./services/review";
import { submissionService } from "./services/submissions";
import type { VerifyUploadProof } from "./services/submission-types";
import { uploadService } from "./services/uploads";

export { defaultArchiveLimits, inspectPluginArchive } from "./services/archive";
export { PluginInspectionError } from "./services/inspection-types";
export type { ArchiveLimits, InspectionOptions, PluginCompatibility } from "./services/inspection-types";
export type { PluginBrowserHandler, PluginUploadProof } from "./services/submission-types";

/** Wires author uploads to private storage and administrator reviews to the platform publication store. */
export function createPluginsModule(options: {
  db: PostgresJsDatabase;
  objectStore: ObjectStore | null;
  compatibility: PluginCompatibility;
  identity: SystemPublicationDependencies["identity"];
  verifyUploadProof: VerifyUploadProof;
  resolveRuntime(request: Request): Promise<PluginWorkspaceIdentity | null>;
}) {
  const repo = submissionRepository(options.db);
  const submissions = submissionService(repo);
  const uploads = uploadService(repo, options.objectStore, options.compatibility, options.verifyUploadProof);
  return {
    browser: browserRoutes(uploads, submissions),
    plugin: new Elysia({ name: "mothership.plugins" })
      .use(uploadRoutes(uploads))
      .use(adminSubmissionRoutes(submissions, reviewService(options), options.identity.actor)),
  };
}
