/** A file in the immutable distribution, never an arbitrary server path. */
export type PluginFile = { path: string; size: number; sha256: string };
/** An enterprise resource reference grants no additional permission. */
export type PluginDependency = { kind: "skill" | "mcp" | "agent" | "knowledge"; resourceId: string; versionId: string };
/** Immutable publication contents. */
export type PluginDefinition = {
  format: 1;
  artifactId: string;
  packageName: string;
  packageVersion: string;
  sha256: string;
  size: number;
  dshRange: string;
  description: string;
  files: PluginFile[];
  bundledDependencies: { name: string; version: string; sha256: string; license: string | null }[];
  dependencies: PluginDependency[];
};
/** Frozen author submission; first publication has no resourceId yet. */
export type PluginSubmission = {
  id: string;
  resourceId: string | null;
  artifactId: string;
  name: string;
  packageName: string;
  packageVersion: string;
  notes: string;
  definition: PluginDefinition;
  authorId: string;
  source: { kind: "managed-dsh"; organizationId: string; workspaceId: string };
  revision: number;
  status: "pending" | "published" | "rejected" | "withdrawn";
  reason: string | null;
  publishedVersionId: string | null;
};
/** The server resolves this from a proven running workspace, never request JSON. */
export type PluginWorkspaceIdentity = {
  userId: string;
  organizationId: string;
  memberId: string;
  workspaceId: string;
  instanceId: string;
};
/** A complete answer to one exact set of installed versions. */
export type PluginPolicyReply = {
  format: 1;
  complete: true;
  generation: number;
  requestDigest: string;
  policyDigest: string;
  items: {
    resourceId: string;
    versionId: string;
    allowed: boolean;
    reason: "allowed" | "unavailable" | "organization" | "dependency" | "identity";
  }[];
};
/** The server recomputes requestDigest from the normalized bounded item set. */
export type PluginPolicyRequest = {
  format: 1;
  generation: number;
  requestDigest: string;
  items: { resourceId: string; versionId: string }[];
};
/** Inspection precedes storage association and cannot invent an artifact ID. */
export type PluginArchiveInspection = {
  name: string;
  definition: Omit<PluginDefinition, "artifactId">;
  unpackedBytes: number;
};
/** Last observed state is distinct from both user intent and platform policy. */
export type PluginInstallation = {
  id: string;
  resourceId: string;
  versionId: string | null;
  workspaceId: string;
  userEnabled: boolean;
  policy: "allowed" | "denied" | "unknown";
  observed: "missing" | "disabled" | "running" | "restart-required" | "failed" | "unknown";
  generation: number;
  operationId: string | null;
  observedAt: string | null;
};

/** Reserved browser gateway namespace for the managed workspace plugin center. */
export const pluginBrowserPath = "/_mothership/plugins";

/** Fields the author confirms before any Host upload. */
export interface PluginUploadIntent {
  resourceId: string | null;
  packageName: string;
  packageVersion: string;
  name: string;
  notes: string;
  sha256: string;
  size: number;
  idempotencyKey: string;
}

/** Author-visible receipt. Only an unclaimed uploading intent can be abandoned for replacement. */
export interface PluginUploadStatus {
  id: string;
  status: "uploading" | "ready" | "invalid" | "expired" | "deleting" | "deleted";
  expiresAt: string;
  claimed: boolean;
  submissionId: string | null;
}

/** First creation returns the one Host credential. Idempotent lookups return null in its place. */
export type PluginUploadIntentReply = PluginUploadStatus & { token: string | null };

/** Approval pins both reviewed revisions and the digest of the frozen artifact. */
export interface PluginApprovalInput {
  submissionId: string;
  submissionRevision: number;
  resourceRevision: number | null;
  artifactSha256: string;
  operationId: string;
}

/** Rejection applies to the observed pending revision, independently of publication. */
export interface PluginRejectionInput {
  submissionRevision: number;
  reason: string;
  operationId: string;
}

/** Original publication receipt, including the immutable reviewed contents and ISO timestamp. */
export type PluginApprovalReply = import("@mothership/publications/contracts").SystemVersion<PluginDefinition>;

/** Frozen terminal submission returned by the rejection operation. */
export type PluginRejectionReply = PluginSubmission;
