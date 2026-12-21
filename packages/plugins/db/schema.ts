import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { PluginArchiveInspection, PluginDefinition, PluginInstallation, PluginSubmission, PluginSourceCode } from "../contracts";

const id = () => uuid().primaryKey().defaultRandom();
const time = (name: string) => timestamp(name, { withTimezone: true });
const created = () => time("created_at").defaultNow().notNull();
const bytes = (name: string) => bigint(name, { mode: "number" });

/** One immutable object key per intent. Only the digest of its bearer is persisted. */
export const pluginArtifact = pgTable(
  "plugin_artifacts",
  {
    id: id(),
    objectKey: text("object_key").notNull().unique(),
    sourceKind: text("source_kind", { enum: ["managed-dsh", "console"] }).notNull().default("managed-dsh"),
    targetRevision: integer("target_revision"),
    uploaderId: text("uploader_id").notNull(),
    organizationId: uuid("organization_id"),
    workspaceId: uuid("workspace_id"),
    memberId: uuid("member_id"),
    instanceId: uuid("instance_id"),
    tokenDigest: text("token_digest").unique(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    targetResourceId: uuid("target_resource_id"),
    expectedPackageName: text("expected_package_name").notNull(),
    expectedPackageVersion: text("expected_package_version").notNull(),
    submissionName: text("submission_name").notNull(),
    submissionNotes: text("submission_notes").notNull(),
    sourceCode: jsonb("source_code").$type<PluginSourceCode[]>(),
    intentDigest: text("intent_digest").notNull(),
    sourceProofId: text("source_proof_id"),
    expectedSha256: text("expected_sha256").notNull(),
    expectedSize: bytes("expected_size").notNull(),
    sha256: text(),
    size: bytes("size"),
    inspection: jsonb().$type<PluginArchiveInspection>(),
    status: text({ enum: ["uploading", "ready", "invalid", "deleting", "deleted"] })
      .notNull()
      .default("uploading"),
    expiresAt: time("expires_at").notNull(),
    createdAt: created(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "plugin_artifact_source",
      sql`(${t.sourceKind} = 'managed-dsh' and ${t.organizationId} is not null and ${t.workspaceId} is not null
        and ${t.memberId} is not null and ${t.instanceId} is not null and ${t.tokenDigest} is not null and ${t.targetRevision} is null)
        or (${t.sourceKind} = 'console' and ${t.organizationId} is null and ${t.workspaceId} is null
        and ${t.memberId} is null and ${t.instanceId} is null and ${t.tokenDigest} is null and ${t.sourceProofId} is null)`,
    ),
    check(
      "plugin_artifact_frozen_input",
      sql`char_length(${t.submissionName}) between 1 and 120 and char_length(${t.submissionNotes}) <= 2000
      and ${t.intentDigest} ~ '^[a-f0-9]{64}$' and ${t.expectedSha256} ~ '^[a-f0-9]{64}$' and ${t.tokenDigest} ~ '^[a-f0-9]{64}$'`,
    ),
    unique("plugin_artifact_upload_intent_unique").on(t.workspaceId, t.uploaderId, t.idempotencyKey),
    check("plugin_artifact_status", sql`${t.status} in ('uploading','ready','invalid','deleting','deleted')`),
    check("plugin_artifact_size", sql`${t.expectedSize} > 0 and (${t.size} is null or ${t.size} >= 0)`),
    check(
      "plugin_artifact_ready",
      sql`${t.status} <> 'ready' or (${t.sha256} is not null and ${t.sha256} = ${t.expectedSha256} and ${t.size} is not null and ${t.size} = ${t.expectedSize} and ${t.inspection} is not null)`,
    ),
    index().on(t.status, t.expiresAt),
  ],
);

/** A frozen candidate may precede the creation of its publications resource. */
export const pluginSubmission = pgTable(
  "plugin_submissions",
  {
    id: id(),
    resourceId: uuid("resource_id"),
    artifactId: uuid("artifact_id")
      .notNull()
      .references(() => pluginArtifact.id),
    name: text().notNull(),
    packageName: text("package_name").notNull(),
    packageVersion: text("package_version").notNull(),
    notes: text().notNull(),
    definition: jsonb().$type<PluginDefinition>().notNull(),
    sourceCode: jsonb("source_code").$type<PluginSourceCode[]>(),
    authorId: text("author_id").notNull(),
    sourceKind: text("source_kind", { enum: ["managed-dsh"] })
      .notNull()
      .default("managed-dsh"),
    organizationId: uuid("organization_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    revision: integer().notNull().default(1),
    status: text().$type<PluginSubmission["status"]>().notNull().default("pending"),
    reviewerId: text("reviewer_id"),
    reason: text(),
    publishedVersionId: uuid("published_version_id"),
    createdAt: created(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index().on(t.artifactId),
    uniqueIndex("plugin_submissions_pending_name_idx")
      .on(t.packageName)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex("plugin_submissions_published_semver_idx")
      .on(t.packageName, t.packageVersion)
      .where(sql`${t.status} = 'published'`),
    check("plugin_submission_status", sql`${t.status} in ('pending','published','rejected','withdrawn')`),
    check("plugin_submission_source", sql`${t.sourceKind} = 'managed-dsh'`),
    check(
      "plugin_submission_published",
      sql`${t.status} <> 'published' or (${t.resourceId} is not null and ${t.publishedVersionId} is not null)`,
    ),
  ],
);

/** The first approved publication permanently claims the native package name. */
export const pluginMaintainer = pgTable("plugin_maintainers", {
  id: id(),
  resourceId: uuid("resource_id").unique().notNull(),
  packageName: text("package_name").unique().notNull(),
  userId: text("user_id").notNull(),
  createdAt: created(),
});

/** Per-workspace preferences, independent policy and last reported runtime observation. */
export const pluginInstallation = pgTable(
  "plugin_installations",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull(),
    instanceId: uuid("instance_id"),
    resourceId: uuid("resource_id").notNull(),
    versionId: uuid("installed_version_id"),
    userEnabled: boolean("user_enabled").notNull().default(false),
    policy: text().$type<PluginInstallation["policy"]>().notNull().default("unknown"),
    observed: text().$type<PluginInstallation["observed"]>().notNull().default("unknown"),
    generation: integer().notNull().default(0),
    operationId: uuid("operation_id"),
    observedAt: time("observed_at"),
  },
  (t) => [
    unique().on(t.workspaceId, t.resourceId),
    check("plugin_installation_policy", sql`${t.policy} in ('allowed','denied','unknown')`),
    check(
      "plugin_installation_observed",
      sql`${t.observed} in ('missing','disabled','running','restart-required','failed','unknown')`,
    ),
  ],
);

/** Idempotency and sanitized results for review and runtime operations. */
export const pluginOperation = pgTable("plugin_operations", {
  id: id(),
  operationId: uuid("operation_id").notNull().unique(),
  kind: text().notNull(),
  actorId: text("actor_id").notNull(),
  artifactId: uuid("artifact_id").references(() => pluginArtifact.id),
  submissionId: uuid("submission_id").references(() => pluginSubmission.id),
  versionId: uuid("version_id"),
  resourceId: uuid("resource_id"),
  workspaceId: uuid("workspace_id"),
  targetDigest: text("target_digest").notNull(),
  generation: integer(),
  result: jsonb(),
  createdAt: created(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [unique().on(t.kind, t.artifactId)]);

/** Expiring private application exports. No cascading references: cleanup must retain all object keys. */
export const appExport = pgTable(
  "app_exports",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull(),
    userId: text("user_id").notNull(),
    memberId: uuid("member_id").notNull(),
    generation: uuid().notNull(),
    workspaceKind: text("workspace_kind", { enum: ["cloud", "local"] }).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    instanceId: uuid("instance_id").notNull(),
    proofId: text("proof_id").notNull(),
    operationIds: uuid("operation_ids").array().notNull(),
    attempt: uuid().notNull(),
    input: jsonb().$type<import("../src/services/export-input").ExportInput>().notNull(),
    contentHash: text("content_hash").notNull(),
    objectKey: text("object_key").notNull().unique(),
    expectedSize: bytes("expected_size"),
    expectedSha256: text("expected_sha256"),
    size: bytes("size"),
    sha256: text(),
    parts: jsonb().$type<import("../src/services/export-transfer").ExportPart[]>().notNull().default([]),
    status: text({
      enum: ["building", "uploading", "verifying", "ready", "failed", "cancelled", "deleting"],
    }).notNull(),
    createdAt: created(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    deadline: time("deadline").notNull(),
    completedAt: time("completed_at"),
    expiresAt: time("expires_at"),
    requestId: text("request_id").notNull(),
    errorCode: text("error_code"),
    errorParams: jsonb("error_params").$type<{ maxBytes: number }>(),
    leaseId: uuid("lease_id"),
    leaseUntil: time("lease_until"),
    readers: jsonb().$type<Record<string, number>>().notNull().default({}),
    cleaned: boolean().notNull().default(false),
  },
  (t) => [
    check(
      "app_exports_status",
      sql`${t.status} in ('building','uploading','verifying','ready','failed','cancelled','deleting')`,
    ),
    check("app_exports_scope", sql`${t.workspaceKind} in ('cloud','local') and cardinality(${t.operationIds}) > 0`),
    check(
      "app_exports_digest",
      sql`${t.contentHash} ~ '^[a-f0-9]{64}$' and ${t.expectedSha256} ~ '^[a-f0-9]{64}$' and ${t.expectedSize} between 1 and 524288000`,
    ),
    check(
      "app_exports_ready",
      sql`${t.status} <> 'ready' or (${t.completedAt} is not null and ${t.expiresAt} is not null
    and ${t.size} is not null and ${t.expectedSize} is not null and ${t.size} = ${t.expectedSize}
    and ${t.sha256} is not null and ${t.expectedSha256} is not null and ${t.sha256} = ${t.expectedSha256})`,
    ),
    uniqueIndex("app_exports_active")
      .on(t.workspaceKind, t.workspaceId, t.generation)
      .where(sql`${t.status} in ('building','uploading','verifying')`),
    index("app_exports_recent").on(
      t.userId,
      t.organizationId,
      t.generation,
      t.workspaceKind,
      t.workspaceId,
      t.createdAt,
    ),
    index("app_exports_reuse").on(t.userId, t.workspaceId, t.contentHash),
    index("app_exports_deadline").on(t.status, t.deadline),
    index("app_exports_expiration").on(t.status, t.expiresAt),
  ],
);
