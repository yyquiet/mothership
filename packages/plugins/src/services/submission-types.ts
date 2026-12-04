import type { PluginWorkspaceIdentity } from "../../contracts";

/** Opaque server-side reference to the original login, limited to this upload. */
export type PluginUploadProof = PluginWorkspaceIdentity & { uploadId: string; proofId: string };

/** A per-request gateway context. Only the gateway can mint a proof for a new upload ID. */
export type PluginBrowserContext = {
  identity: PluginWorkspaceIdentity;
  issueProof(uploadId: string): string | null;
};
export type PluginBrowserHandler = (request: Request, context: PluginBrowserContext) => Promise<Response>;

/** Only stable, public errors cross the submission/HTTP boundary. */
export class SubmissionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
