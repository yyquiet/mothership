import type { SystemResourceEntry } from "@mothership/publications/contracts";

/** The immutable platform binding, never a snapshot of WeKnora's configuration or documents. */
export type KnowledgeBinding = { instanceId: string; knowledgeBaseId: string };

/** Upstream counts are absent when they cannot be read, rather than a synthetic zero. */
export type KnowledgeDocumentStats = { total: number; ready: number; processing: number; failed: number };

/** A non-secret subset of current upstream configuration displayed by the platform. */
export type KnowledgeConfiguration = {
  embeddingModelId?: string;
  embeddingModelName?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  ocrEnabled?: boolean;
  questionGenerationEnabled?: boolean;
};

/** A library read from the configured WeKnora workspace, including its platform association if any. */
export type KnowledgeSource = {
  id: string;
  name: string;
  description: string;
  type: string;
  supported: boolean;
  unsupportedReason?: string;
  configuration: KnowledgeConfiguration;
  documents: KnowledgeDocumentStats | null;
  linkedResourceId?: string;
};

/** Platform access policy combined with a fresh, nullable upstream view. */
export type KnowledgeEntry = SystemResourceEntry<KnowledgeBinding> & {
  source: KnowledgeSource | null;
  upstreamStatus: "ready" | "missing" | "unavailable";
  upstreamMessage?: string;
  maintenance: boolean;
};

/** Actual upstream processing state normalized for the management interface. */
export type KnowledgeDocument = {
  id: string;
  title: string;
  source: "file" | "text" | "url";
  status: "ready" | "processing" | "failed" | "deleting";
  stage?: string;
  error?: string;
  errorCode?: string;
  size?: number;
  updatedAt?: string;
  canRetry: boolean;
};

/** Paged native document listing; no local content catalog is maintained. */
export type KnowledgeDocumentPage = { items: KnowledgeDocument[]; total: number; page: number; pageSize: number };

/** Parsed document content obtained only after validating its actual knowledge-base ownership. */
export type KnowledgeDocumentPreview = { document: KnowledgeDocument; content: string; nextCursor?: string };

/** Administrator-only original manual text and its upstream change marker, never reconstructed from chunks. */
export type KnowledgeTextDraft = { document: KnowledgeDocument; content: string; stamp: string };

/** Safe operation locators and actual outcomes, without source content or service credentials. */
export type KnowledgeOperation = {
  id: string;
  kind: string;
  targetId?: string;
  upstreamId?: string;
  status: string;
  updatedAt: string;
};

/** The original document generation shown to an administrator before deletion or replacement cleanup. */
export type KnowledgeOperationReview = {
  operation: KnowledgeOperation;
  revision: number;
  deleteHistoryUnconfirmed?: true;
  original?: { title: string; stamp: string; updatedAt?: string } | null;
};

/** A verified, currently readable upstream match with no anonymous upstream resource URLs. */
export type KnowledgeSearchHit = {
  id: string;
  documentId: string;
  title: string;
  content: string;
  position?: string;
  score?: number;
};

/** The configured service's real availability and native login capability. */
export type KnowledgeServiceStatus = {
  configured: boolean;
  state: "ready" | "unconfigured" | "unavailable";
  version: "v0.9.1";
  sso: "enabled" | "disabled" | "unavailable";
  message?: string;
};

/** Search results contain verified excerpts without a generated answer. */
export type KnowledgeSearchResult = { results: KnowledgeSearchHit[] };

/** A condition narrows existing use grants to one subject in one installed source. */
export type KnowledgeGroupCondition = { sourceId: string; kind: "group" | "department"; externalId: string };
/** The host resolves the current provider version and configuration during preview. */
export type KnowledgeGroupChoice = KnowledgeGroupCondition & { name: string; sourceName: string; digest: string; configRevision: string };
/** An unavailable binding is retained and distinguishable from an unbound library. */
export type KnowledgeGroupState = {
  revision: number;
  policy: KnowledgeGroupChoice | null;
  available: boolean;
  options: KnowledgeGroupChoice[];
};
/** Members are identified within their organization, even when personally granted in multiple organizations. */
export type KnowledgePolicyMember = { userId: string; memberId: string; name: string; organizationId: string; organization: string };
/** One-use preview bound to the actor, resource, membership scope, candidate and revisions. */
export type KnowledgePolicyPreview = {
  previewId: string; choice: KnowledgeGroupChoice | null; lost: KnowledgePolicyMember[]; gained: KnowledgePolicyMember[];
  references: import("@mothership/publications/contracts").ResourceReference[];
};
