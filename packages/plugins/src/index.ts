import { createSystemPublicationRoutes, type SystemPublicationDependencies } from "@mothership/publications";
import { Elysia, t } from "elysia";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ObjectStore } from "@mothership/oss";
import type { PluginDefinition } from "../contracts";
import { submissionRepository } from "./repositories/submissions";
import { adminSubmissionRoutes } from "./routes/admin";
import { browserRoutes } from "./routes/browser";
import { uploadRoutes } from "./routes/runtime";
import type { PluginCompatibility } from "./services/inspection-types";
import { reviewService } from "./services/review";
import { createSubmissionPermission, submissionService } from "./services/submissions";
import type { VerifyUploadProof } from "./services/submission-types";
import { directUploadService } from "./services/direct-upload";
import { uploadService } from "./services/uploads";

import { runtimeCatalogRoutes, type ResolvePluginRuntime } from "./routes/runtime-catalog";
import { receiptRepository } from "./repositories/receipts";
import { catalogService } from "./services/catalog";
import { pluginReferences } from "./services/references";
import { publicationStore } from "./services/publication-store";
import { artifactReconciliation } from "./services/reconciliation";
import { reconciliationRepository } from "./repositories/reconciliation";
import { artifactService } from "./services/artifacts";
import type { PluginDependencies } from "./services/dependencies";

import { appExportService } from "./services/app-exports";
import type { AppExportDependencies } from "./services/export-input";
export type { AppExportService, AppExportJob } from "./services/app-exports";
export type { AppExportContext, AppExportDependencies, AppExportRuntime, AppExportScope, ExportInput, ExportRequest, StandaloneDescriptor } from "./services/export-input";
import { defaultArchiveLimits } from "./services/archive";
export { defaultArchiveLimits, inspectPluginArchive, readDeploymentLimits } from "./services/archive";
export { PluginInspectionError } from "./services/inspection-types";
export type { ArchiveLimits, InspectionOptions, PluginCompatibility } from "./services/inspection-types";
export type { PluginBrowserHandler, PluginUploadProof } from "./services/submission-types";

/** Wires author uploads to private storage and administrator reviews to the platform publication store. */
export function createPluginsModule(options: {
  db: PostgresJsDatabase;
  objectStore: ObjectStore | null;
  compatibility: PluginCompatibility;
  limits?: import("./services/inspection-types").ArchiveLimits;
  identity: SystemPublicationDependencies["identity"];
  verifyUploadProof: VerifyUploadProof;
  resolveRuntime: ResolvePluginRuntime;
  lockReceiptWorkspace?: import("./routes/runtime-catalog").LockReceiptWorkspace;
  currentReportInstance?: (instanceId: string, workspaceId: string) => Promise<boolean>;
  sources?: PluginDependencies;
  appExports?: AppExportDependencies;
}) {
  const limits = options.limits ?? defaultArchiveLimits;
  const repo = submissionRepository(options.db);
  const submissions = submissionService(repo);
  const maySubmit = createSubmissionPermission(options.identity);
  const store = publicationStore(options.db, options.identity, options.sources);
  const uploads = uploadService(
    repo,
    options.objectStore,
    options.compatibility,
    async (proof, tx) => await options.verifyUploadProof(proof, tx) && await maySubmit(proof, tx),
    (tx, userId) => options.identity.activePlatformPermission(tx, userId, "plugin.write"),
    async id => (await store.publicationSnapshot(id))?.definition.packageVersion ?? null,
    limits,
  );
  const catalog = catalogService(store, repo, options.sources),
    receipts = receiptRepository(options.db);
  const artifacts = artifactService(repo, options.objectStore);
  return {
    appExports: options.appExports ? appExportService({
      ...options, ...options.appExports, limits, catalog,
    }) : null,
    reconcile: artifactReconciliation(
      reconciliationRepository(options.db, store.storedDefinitions),
      options.objectStore,
    ),
    ...pluginReferences(store, options),
    browser: browserRoutes(uploads, submissions, catalog, receipts, maySubmit, async id => {
      const version = await store.publicationSnapshot(id);
      return version ? { name: version.name, definition: version.definition } : null;
    }),
    plugin: new Elysia({ name: "mothership.plugins" })
      .use(
        createSystemPublicationRoutes({
          identity: options.identity,
          kind: "plugin",
          path: "/api/plugins",
          schema: t.Unsafe<PluginDefinition>({}),
          reviewedOnly: true,
          store,
        }),
      )
      .use(
        runtimeCatalogRoutes(
          options.resolveRuntime,
          options.identity,
          catalog,
          artifacts,
          receipts,
          store.versionOwner,
          limits,
          options.lockReceiptWorkspace,
        ),
      )
      .use(uploadRoutes(uploads))
      .use(
        adminSubmissionRoutes(submissions, reviewService(options), directUploadService(options), options.identity.actor, artifacts, store, (id) =>
          receipts.recent(id, options.currentReportInstance ?? (async () => false)),
        ),
      ),
  };
}

export { pluginErrorCodes } from "./services/submission-types";
export { exportRoutes } from "./routes/app-exports";
