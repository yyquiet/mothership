/** A file in the immutable distribution, never an arbitrary server path. */
export type PluginFile = { path: string; size: number; sha256: string };
/** An enterprise resource reference grants no additional permission. */
export type PluginDependency = { kind: "skill" | "mcp" | "agent" | "knowledge"; resourceId: string; versionId: string };
/** A frozen native plugin entry. Groups are excluded; null defaults are conditional declarations, not runtime observations. */
export type PluginComponent = {
  id: string | null;
  name: string;
  moduleName: string;
  packageName: string | null;
  packageVersion: string | null;
  defaultEnabled: boolean | null;
  patch: string;
  entryFile: string | null;
  configSha256: string;
};
/** Older distributions may have no inventory; incomplete projections must not be presented as a complete count. */
export type PluginComponents = { complete: boolean; items: PluginComponent[] };
/** Workbench-local authoring hints, never filesystem or authorization authority. Content remains pinned in the archive. */
export type PluginCompositionSource = {
  projectId: string;
  packageName: string;
  packageVersion: string;
  entryIds: string[];
  sha256: string;
};
/** Private, informational source observations; never included in installation definitions or authorization decisions. */
export type PluginSourceCode = {
  projectId: string;
  packageName: string;
  repository: string | null;
  directory: string | null;
  commit: string | null;
  branch: string | null;
  remote: string | null;
  git: "available" | "not-installed" | "not-repository" | "unreadable" | "declared";
  worktree: "clean" | "dirty" | "unknown";
  push: "pushed" | "not-pushed" | "unverified" | "not-configured";
  checkedAt: string;
};
/** Non-blocking inspection results. Consumers localize these codes at render time. */
export type PluginInspectionWarning = {
  rule: "dynamicImport" | "dynamicRequire" | "optionalFallback" | "missingExport" | "invalidIcon" | "invalidLocale";
  file?: string;
};
/** Immutable publication contents. */
export type PluginDefinition = {
  /** Server-assigned origin on versions published from the console without a submission. */
  adminUpload?: true;
  format: 1;
  artifactId: string;
  packageName: string;
  packageVersion: string;
  sha256: string;
  size: number;
  dshRange: string;
  /** True when the version is the checked host, not an author-supplied constraint. */
  dshRangeInferred?: true;
  inspectionWarnings?: PluginInspectionWarning[];
  description: string;
  /** Exported DSH display metadata. Older versions retain only the original description. */
  localized?: Record<string, { title?: string; description?: string }>;
  files: PluginFile[];
  bundledDependencies: { name: string; version: string; sha256: string; license: string | null }[];
  dependencies: PluginDependency[];
  components?: PluginComponents;
  composition?: PluginCompositionSource[];
};
/** Advisory grant information aligned with legacy warning strings. Null preserves a text-only item. */
export type PluginGrantGap = Pick<PluginDependency, "kind" | "versionId"> | { name: string; number: number };
/** A private upload bound to the current account and the observed resource revision. */
export type PluginUploadPreview = {
  id: string;
  name: string;
  definition: PluginDefinition;
  expiresAt: string;
  dependencyWarnings: string[];
  dependencyGaps?: (PluginGrantGap | null)[];
  current: {
    id: string;
    revision: number;
    packageVersion: string;
    withdrawnAt: string | null;
    enabled: boolean;
    organizationIds: string[] | null;
    userIds: string[];
  } | null;
};
/** The preview ID is in the URL. Each confirmed release has its own retry key. */
export type PluginDirectPublishInput = {
  operationId: string;
  artifactSha256: string;
  resourceRevision: number | null;
  name: string;
  notes: string;
};
/** Frozen author submission; first publication has no resourceId yet. */
export type PluginSubmission = {
  /** Admin preview only, recomputed from current dependency policy. */
  dependencyWarnings?: string[];
  dependencyGaps?: (PluginGrantGap | null)[];
  /** Structural failures block approval, never inspection or rejection. */
  dependencyFailure?: { code: string; message: string; status: number };
  id: string;
  resourceId: string | null;
  artifactId: string;
  name: string;
  packageName: string;
  packageVersion: string;
  notes: string;
  definition: PluginDefinition;
  sourceCode?: PluginSourceCode[];
  authorId: string;
  source: { kind: "managed-dsh"; organizationId: string; workspaceId: string };
  /** ISO timestamp of the original frozen submission. */
  submittedAt: string;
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
/** A signed denied context may still prove which physical installation belongs to the current instance. */
export type PluginWorkspaceDenial = {
  code: "PLUGIN_WORKSPACE_DENIED";
  binding?: Pick<PluginWorkspaceIdentity, "workspaceId" | "instanceId">;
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
/** requestDigest = hex SHA-256 of UTF-8 JSON(items), lowercase UUIDs sorted by resourceId, fields resourceId then versionId.
 * policyDigest uses the same encoding over the returned items (resourceId, versionId, allowed, reason).
 * generation is echoed separately. Each resource and version appears at most once.
 */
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
  instanceId: string | null;
};

/** Browser confirmation and download requests stay on the authenticated gateway. */
export const appExportBrowserPath = "/api/v1/workbench/app-exports";
/** Reserved browser gateway namespace for the managed workspace plugin center. */
export const pluginBrowserPath = "/api/v1/workbench/plugins";

/** Optional browser precondition binding a plugin view to the same proven workbench identity. */
export const pluginBrowserBindingHeader = "x-mothership-plugin-binding";

/** Fields the author confirms before any Host upload. */
export interface PluginUploadIntent {
  sourceCode?: PluginSourceCode[];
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

/** Host synchronization bounds shared with native clients. */
export const pluginPolicyLimits = { maxItems: 128, maxGeneration: 2147483647 } as const;
/** Scoped catalog metadata never exposes organizational grants or private object keys. */
export type PluginCatalogVersion = {
  /** 旧控制层不返回此字段，按成员自主安装处理。 */
  forceInstall?: boolean;
  resourceId: string;
  versionId: string;
  number: number;
  name: string;
  packageName: string;
  packageVersion: string;
  notes: string | null;
  publishedAt: string;
  withdrawnAt: string | null;
  current: boolean;
};
/** Only a currently usable exact version includes its full manifest. */
export type PluginVersionDetail = PluginCatalogVersion & { definition: PluginDefinition };
/** Authorized history includes withdrawn metadata and a current availability reason. */
export type PluginVersionHistory = PluginCatalogVersion & {
  reason: "withdrawn" | PluginPolicyReply["items"][number]["reason"];
};
/** Last observation is an assertion made by the workspace; server authorization is independently calculated. */
export type PluginReceipt = Pick<
  PluginInstallation,
  "resourceId" | "versionId" | "userEnabled" | "policy" | "observed" | "generation" | "operationId"
>;
export type PluginReceiptReply = PluginInstallation & { source: "workspace-report"; fresh: boolean };
/** UTF-8 source is always carried as JSON. Binary or large content has metadata only. */
export type PluginFilePreview = PluginFile & { text: string | null };

/** 最近导出的公开投影，不含企业清单、工作台凭证和存储键。 */
export type AppExportSummary = {
  /** User-provided settings only. A retry must re-read and authorize each current Bundle. */
  description: string;
  pluginNames: string[];
  id: string;
  name: string;
  version: string;
  status: "building" | "uploading" | "verifying" | "ready" | "failed" | "cancelled" | "deleting";
  createdAt: string;
  expiresAt: string | null;
  size: number | null;
  sha256: string | null;
  errorCode: string | null;
  errorParams?: { maxBytes: number } | null;
  requestId: string;
};
