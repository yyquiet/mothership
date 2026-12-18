import type { CommonErrorCode } from "@mothership/api/contracts";
import type { Actor } from "@mothership/identity";
import type { ResourceAccess, ResourceScope, SystemPublicationDependencies } from "@mothership/publications";
import type { ResourceDependencyImpact, ResourceImpactProposal, ResourceReference } from "@mothership/publications/contracts";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { KnowledgeBinding, KnowledgeDocument, KnowledgeDocumentPage, KnowledgeSource } from "../contracts";

/** Server-only configuration for one managed, API-key-scoped WeKnora workspace. */
export type WeKnoraConfig = { baseURL: URL; key: string; instanceId: string; workspaceId?: string; frontendURL: URL;
  mcp?: { endpointId: string; token: string } };
/** Current native metadata needed to verify ownership and read consistency. */
export type EngineDocument = { view: KnowledgeDocument; libraryId: string; readable: boolean; stamp: string; ingestOperationId?: string };
/** Lossless administrator editing source; never used for member previews. */
export type EngineTextDraft = { document: EngineDocument; content: string; stamp: string };
/** A current chunk, never a stored content snapshot or public resource URL. */
export type EngineChunk = { id: string; documentId: string; libraryId: string; content: string; readable: boolean; stamp: string; position?: string };
/** Semantic retrieval candidates still require current document/chunk verification. */
export type EngineMatch = { id: string; documentId: string; libraryId: string; content: string; score?: number };
/** Narrow knowledge-engine boundary; vendor protocol and credentials stay inside its adapter. */
export interface KnowledgeEngine {
  catalog(): Promise<KnowledgeSource[]>;
  library(id: string): Promise<KnowledgeSource>;
  /** Creates an empty document library, leaving all processing defaults to the engine. */
  createLibrary(input: { name: string; description?: string }): Promise<string>;
  patchLibrary(id: string, patch: { name?: string; description?: string }): Promise<void>;
  duplicate(id: string): Promise<string>;
  documents(id: string, options?: { page?: number; pageSize?: number; query?: string; status?: string }): Promise<KnowledgeDocumentPage>;
  document(id: string): Promise<EngineDocument>;
  /** Exact lookup for recovery. Null requires confirmed absence in the specified library. */
  findDocumentInLibrary(libraryId: string, documentId: string): Promise<EngineDocument | null>;
  text(id: string): Promise<EngineTextDraft>;
  chunks(documentId: string, page: number): Promise<{ items: EngineChunk[]; total: number }>;
  chunk(id: string): Promise<EngineChunk>;
  search(id: string, query: string): Promise<EngineMatch[]>;
  upload(id: string, file: File, name?: string, operationId?: string): Promise<EngineDocument>;
  createText(id: string, title: string, content: string, operationId?: string): Promise<EngineDocument>;
  createURL(id: string, url: string, operationId?: string): Promise<EngineDocument>;
  updateText(id: string, title: string, content: string): Promise<EngineDocument>;
  retry(id: string): Promise<EngineDocument>;
  deleteDocument(id: string): Promise<void>;
  sso(): Promise<boolean>;
}
/** Dependencies are explicitly assembled by the application; the engine is optional at startup. */
export type KnowledgeDependencies = SystemPublicationDependencies & {
  /** Trusted browser origin supplied by application configuration, independent of reverse-proxy Host headers. */
  consoleOrigin?: string;
  access: ResourceAccess;
  config: WeKnoraConfig | null;
  authorizeAgent?: (scope: ResourceScope, agentVersionId: string, knowledgeVersionId: string) => Promise<boolean>;
  dependencyReferences?: (actor: Actor, versionIds: string[], connection?: PostgresJsDatabase) => Promise<ResourceReference[]>;
  dependencyImpact?: (actor: Actor, kind: "knowledge", versionIds: string[], proposal: ResourceImpactProposal) => Promise<ResourceDependencyImpact[]>;
  nativeLaunch?: (actor: Actor, binding?: KnowledgeBinding) => Promise<{ url: string }>;
};
/** Domain-owned reasons, normalized to upper snake case at the HTTP boundary. */
export const knowledgeErrorCodes = [
  "knowledge_request_invalid", "knowledge_upload_invalid", "knowledge_scope_invalid",
  "knowledge_origin_invalid", "knowledge_document_not_found", "knowledge_binding_not_found",
  "knowledge_operation_not_found", "knowledge_binding_changed", "knowledge_binding_incomplete",
  "knowledge_document_processing_failed", "knowledge_document_processing_cancelled",
  "knowledge_source_unchanged", "knowledge_operation_finished", "knowledge_original_unreadable",
  "knowledge_replacement_cleanup_pending", "knowledge_delete_confirmation_required", "knowledge_delete_permission_denied",
  "knowledge_legacy_replacement_unconfirmed", "knowledge_replacement_unreadable",
  "knowledge_replacement_required", "knowledge_original_missing", "knowledge_policy_changed",
  "knowledge_json_required", "knowledge_multipart_required", "knowledge_query_invalid",
  "knowledge_binding_invalid", "knowledge_config_invalid", "knowledge_source_id_invalid",
  "knowledge_type_unsupported", "knowledge_text_not_editable", "knowledge_search_unsupported",
  "knowledge_upload_required", "knowledge_references_unavailable", "knowledge_size_limit",
  "already_associated", "invalid_upstream_response", "knowledge_unconfigured", "maintenance",
  "mcp_unavailable", "operation_identity_changed", "operation_pending", "operation_processing",
  "operation_unfinished", "operation_unknown", "source_conflict", "stale_reference",
  "stale_text", "upstream_conflict", "upstream_missing", "upstream_unavailable",
] as const;

/** Errors deliberately omit upstream response bodies, URLs and credentials. */
export class KnowledgeError extends Error {
  constructor(readonly status: number, message: string, readonly code?: typeof knowledgeErrorCodes[number] | Lowercase<CommonErrorCode>,
    readonly params?: { reason: string } | { maxBytes: number }) { super(message); }
}
