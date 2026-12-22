import type { CommonErrorCode } from "@mothership/api/contracts";
import { inspectionCodes } from "./inspection-types";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginArchiveInspection, PluginWorkspaceIdentity } from "../../contracts";
import { publicPluginDiagnostic, type PluginDiagnostic } from "../../diagnostics";
import { publicPluginLocation } from "./sensitive-path";

/** Opaque server-side reference to the original login, limited to this upload. */
export type PluginUploadProof = PluginWorkspaceIdentity & { uploadId: string; proofId: string };

/** When a connection is supplied, authorization uses only that transaction's connection. */
export type VerifyUploadProof = (binding: PluginUploadProof, connection?: PostgresJsDatabase) => Promise<boolean>;

/** A per-request gateway context. Only the gateway can mint a proof for a new upload ID. */
export type PluginBrowserContext = {
  identity: PluginWorkspaceIdentity;
  workspaceKind?: "cloud" | "local";
  verify(connection?: PostgresJsDatabase): Promise<boolean>;
  issueProof(uploadId: string): string | null;
  releaseProof?(proofId: string): void;
};
export type PluginBrowserHandler = (request: Request, context: PluginBrowserContext) => Promise<Response>;

/** Reuses the per-request gateway identity after reading metadata and again when committing its write. */
export async function requireBrowser(ctx: PluginBrowserContext, connection?: PostgresJsDatabase) {
  if (!(await ctx.verify(connection))) throw new SubmissionError(401, "workspace-access-expired");
}

type KebabCase<T extends string> = T extends `${infer A}_${infer B}` ? `${A}-${KebabCase<B>}` : T;

/** Domain-owned reasons, normalized to upper snake case at the HTTP boundary. */
export const pluginErrorCodes = [
  ...inspectionCodes,
  "APP_EXPORT_SOURCE_CHANGED",
  "APP_EXPORT_BUNDLE_LIMIT",
  "APP_EXPORT_SIZE_LIMIT",
  "APP_EXPORT_QUOTA_EXCEEDED",
  "APP_EXPORT_INTEGRITY_FAILED",
  "APP_EXPORT_EXPIRED",
  "APP_EXPORT_INTERRUPTED",
  "PLUGIN_WORKSPACE_DENIED", "admin-required", "archive-metadata-invalid", "archive-mismatch",
  "artifact-changed", "artifact-unavailable", "dependency-service-unavailable", "file-not-found",
  "host-upload-required", "intent-unavailable", "invalid-intent", "invalid-json",
  "invalid-package", "invalid-policy-binding", "invalid-rejection-reason", "invalid-review-input",
  "invalid-revision", "invalid-runtime-credential", "invalid-runtime-input", "invalid-source-code",
  "json-required", "maintainer-required", "metadata-too-large", "operation-conflict",
  "plugin-dependency-unavailable", "package-already-registered", "package-name-changed", "proof-unavailable", "publication-conflict",
  "resource-revision-changed", "resource-unavailable", "route-not-found", "stale-workspace-report",
  "storage-unavailable", "submission-changed", "submission-conflict", "submission-denied",
  "submission-id-mismatch", "submission-not-found", "submission-service-unavailable", "unknown-plugin-resource",
  "upload-already-claimed", "upload-closed", "upload-expired", "upload-in-progress",
  "upload-incomplete", "upload-not-found", "upload-proof-invalid", "upload-token-invalid",
  "upload-unconfirmed", "version-binding-mismatch", "version-not-new", "version-unavailable",
  "workspace-access-expired",
] as const;

/** Only stable, public errors cross the submission/HTTP boundary. */
export class SubmissionError extends Error {
  readonly location?: string;
  readonly diagnostic?: PluginDiagnostic;
  constructor(
    readonly status: number,
    readonly code: typeof pluginErrorCodes[number] | KebabCase<Lowercase<CommonErrorCode>>,
    location?: string,
    diagnostic?: PluginDiagnostic,
    readonly params?: {limit: number} | {maxBytes: number},
  ) {
    super(code);
    this.location = publicPluginLocation(location);
    this.diagnostic = publicPluginDiagnostic(diagnostic);
  }
}

/** Match PostgreSQL text limits in Unicode characters, including supplementary planes. */
export function validText(value: string, max?: number) {
  return !/[\u0000\uD800-\uDFFF]/u.test(value) && (max === undefined || Array.from(value).length <= max);
}

/** Both upload paths persist archive metadata in PostgreSQL text and jsonb columns. */
export function validateInspectionMetadata({ name, definition }: PluginArchiveInspection) {
  if (
    ![name, definition.description, definition.dshRange].every((value) => validText(value)) ||
    Object.values(definition.localized ?? {}).some(({ title, description }) =>
      !validText(title ?? "") || !validText(description ?? "")) ||
    definition.bundledDependencies.some((item) => item.license !== null && !validText(item.license))
  )
    throw new SubmissionError(422, "archive-metadata-invalid");
}
