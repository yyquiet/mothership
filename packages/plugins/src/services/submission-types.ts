import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginWorkspaceIdentity } from "../../contracts";
import { publicPluginDiagnostic, type PluginDiagnostic } from "../../diagnostics";
import { publicPluginLocation } from "./sensitive-path";

/** Opaque server-side reference to the original login, limited to this upload. */
export type PluginUploadProof = PluginWorkspaceIdentity & { uploadId: string; proofId: string };

/** When a connection is supplied, authorization uses only that transaction's connection. */
export type VerifyUploadProof = (binding: PluginUploadProof, connection?: PostgresJsDatabase) => Promise<boolean>;

/** A per-request gateway context. Only the gateway can mint a proof for a new upload ID. */
export type PluginBrowserContext = {
  identity: PluginWorkspaceIdentity;
  verify(connection?: PostgresJsDatabase): Promise<boolean>;
  issueProof(uploadId: string): string | null;
  releaseProof?(proofId: string): void;
};
export type PluginBrowserHandler = (request: Request, context: PluginBrowserContext) => Promise<Response>;

/** Reuses the per-request gateway identity after reading metadata and again when committing its write. */
export async function requireBrowser(ctx: PluginBrowserContext, connection?: PostgresJsDatabase) {
  if (!(await ctx.verify(connection))) throw new SubmissionError(401, "workspace-access-expired");
}

/** Only stable, public errors cross the submission/HTTP boundary. */
export class SubmissionError extends Error {
  readonly location?: string;
  readonly diagnostic?: PluginDiagnostic;
  constructor(
    readonly status: number,
    readonly code: string,
    location?: string,
    diagnostic?: PluginDiagnostic,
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
