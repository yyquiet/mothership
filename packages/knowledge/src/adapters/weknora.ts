import { z } from "zod";
import { createHash } from "node:crypto";
import type { KnowledgeDocument, KnowledgeSource } from "../../contracts";
import { KnowledgeError, type EngineChunk, type EngineDocument, type KnowledgeEngine, type WeKnoraConfig } from "../types";

const id = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/);
const matchSchema = z.array(z.object({ id, knowledge_id: id, knowledge_base_id: id.optional(), content: z.string(), score: z.number().optional() })).max(100);
const workspace = z.union([z.number().int().nonnegative(), z.string().min(1)]);
const deleted = z.unknown().optional();
const librarySchema = z.object({ id, name: z.string(), description: z.string().default(""), type: z.string().default("document"), tenant_id: workspace,
  embedding_model_id: z.string().optional(), chunking_config: z.object({ chunk_size: z.number().optional(), chunk_overlap: z.number().optional(), overlap: z.number().optional() }).nullish(),
  question_generation_config: z.object({ enabled: z.boolean().optional() }).nullish(), vlm_config: z.object({ enabled: z.boolean().optional() }).nullish(),
  knowledge_count: z.number().int().nonnegative().optional(), processing_count: z.number().int().nonnegative().optional(), deleted_at: deleted });
const documentSchema = z.object({ id, knowledge_base_id: id, tenant_id: workspace, type: z.string(), title: z.string().default(""), file_name: z.string().default(""),
  parse_status: z.enum(["pending", "processing", "finalizing", "completed", "failed", "cancelled", "deleting"]), enable_status: z.string(), updated_at: z.string(), deleted_at: deleted, file_size: z.number().optional(), error_message: z.string().optional(), metadata: z.record(z.string(), z.unknown()).nullish(), channel: z.string().optional() });
const chunkSchema = z.object({ id, knowledge_id: id, knowledge_base_id: id, tenant_id: workspace, content: z.string(), is_enabled: z.boolean(),
  index_status: z.string(), content_revision: z.number().int(), updated_at: z.string(), deleted_at: deleted, chunk_index: z.number().int().optional(), start_at: z.number().optional(), end_at: z.number().optional() });
const envelope = z.object({ success: z.literal(true), data: z.unknown().optional(), enabled: z.boolean().optional(), total: z.number().int().nonnegative().optional(), page: z.number().int().positive().optional(), page_size: z.number().int().positive().optional() });
const gone = (value: unknown) => value !== undefined && value !== null && value !== "";
const invalid = () => new KnowledgeError(502, "Knowledge engine response is invalid", "invalid_upstream_response");
const unavailable = () => new KnowledgeError(503, "Knowledge engine unavailable", "upstream_unavailable");
const pathId = (value: string) => { if (!id.safeParse(value).success) throw new KnowledgeError(422, "Invalid native resource ID", "knowledge_source_id_invalid"); return encodeURIComponent(value); };

/** Fixed official WeKnora v0.9.1 REST adapter; no upstream configuration/content is persisted. */
export function createWeKnoraEngine(config: WeKnoraConfig): KnowledgeEngine {
  if (!["http:", "https:"].includes(config.baseURL.protocol) || config.baseURL.username || config.baseURL.password || !config.key || !config.instanceId)
    throw new KnowledgeError(422, "Invalid knowledge service configuration", "knowledge_config_invalid");
  const own = (tenant: string | number) => { if (config.workspaceId && String(tenant) !== config.workspaceId) throw invalid(); };
  const request = async (path: string, options: RequestInit = {}) => {
    let response: Response;
    const headers = new Headers(options.headers); headers.set("X-API-Key", config.key); headers.set("Accept", "application/json");
    try { response = await fetch(new URL(path, config.baseURL), { ...options, headers, redirect: "error", signal: AbortSignal.timeout(30_000) }); }
    catch { throw unavailable(); }
    if (options.method === "DELETE" && [401, 403].includes(response.status))
      throw new KnowledgeError(403, "WeKnora denied document deletion", "knowledge_delete_permission_denied");
    if (response.status === 404) throw new KnowledgeError(404, "Native resource not found", "upstream_missing", { reason: "RESOURCE" });
    if (!response.ok) throw new KnowledgeError(response.status === 409 ? 409 : 503, response.status === 409 ? "Native resource conflicts with existing content" : "Knowledge engine unavailable", response.status === 409 ? "upstream_conflict" : "upstream_unavailable");
    const length = Number(response.headers.get("Content-Length"));
    if (length > 8 * 1024 * 1024) throw invalid();
    // Bound streamed bodies too; upstream response sizes are not trusted.
    const reader = response.body?.getReader(); if (!reader) throw invalid();
    const chunks: Uint8Array[] = []; let size = 0;
    try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 8 * 1024 * 1024) { await reader.cancel(); throw invalid(); } chunks.push(value); } }
    catch (error) { if (error instanceof KnowledgeError) throw error; throw unavailable(); }
    const bytes = new Uint8Array(size); let offset = 0; for (const part of chunks) { bytes.set(part, offset); offset += part.length; }
    let parsed: unknown; try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw invalid(); }
    const result = envelope.safeParse(parsed); if (!result.success) throw invalid(); return result.data;
  };
  const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const library = (data: unknown): KnowledgeSource => {
    const row = librarySchema.safeParse(data); if (!row.success) throw invalid(); const value = row.data; own(value.tenant_id); if (gone(value.deleted_at)) throw new KnowledgeError(404, "Native library not found", "upstream_missing", { reason: "LIBRARY" });
    return { id: value.id, name: value.name, description: value.description, type: value.type || "document", supported: !value.type || value.type === "document",
      ...(!value.type || value.type === "document" ? {} : { unsupportedReason: "Only document libraries are supported" }),
      configuration: { ...(value.embedding_model_id ? { embeddingModelId: value.embedding_model_id } : {}), ...(value.chunking_config ? { chunkSize: value.chunking_config.chunk_size, chunkOverlap: value.chunking_config.chunk_overlap ?? value.chunking_config.overlap } : {}),
        ...(value.vlm_config ? { ocrEnabled: value.vlm_config.enabled } : {}), ...(value.question_generation_config ? { questionGenerationEnabled: value.question_generation_config.enabled } : {}) }, documents: null };
  };
  const getLibrary = async (id: string) => {
    const value = library((await request(`/api/v1/knowledge-bases/${pathId(id)}`)).data);
    if (value.id !== id) throw invalid();
    return value;
  };
  const document = (data: unknown): EngineDocument => {
    const parsed = documentSchema.safeParse(data); if (!parsed.success) throw invalid(); const row = parsed.data; own(row.tenant_id);
    const status: KnowledgeDocument["status"] = row.parse_status === "completed" ? "ready" : row.parse_status === "deleting" ? "deleting" : ["failed", "cancelled"].includes(row.parse_status) ? "failed" : "processing";
    return { libraryId: row.knowledge_base_id, readable: status === "ready" && row.enable_status === "enabled" && !gone(row.deleted_at), stamp: JSON.stringify([row.updated_at, row.parse_status, row.enable_status, row.deleted_at]),
      ingestOperationId: typeof row.metadata?._mothership_operation === "string" ? row.metadata._mothership_operation : row.channel?.startsWith("mothership:") ? row.channel.slice(11) : undefined,
      view: { id: row.id, title: row.title || row.file_name || "Untitled", source: row.type === "manual" ? "text" : row.type === "url" ? "url" : "file", status,
        stage: row.parse_status, ...(status === "failed" ? {
          error: row.parse_status === "cancelled" ? "Native document processing was cancelled" : "Native document processing failed",
          errorCode: row.parse_status === "cancelled" ? "KNOWLEDGE_DOCUMENT_PROCESSING_CANCELLED" : "KNOWLEDGE_DOCUMENT_PROCESSING_FAILED",
        } : {}), canRetry: status === "failed", size: row.file_size, updatedAt: row.updated_at } };
  };
  const chunk = (data: unknown): EngineChunk => {
    const parsed = chunkSchema.safeParse(data); if (!parsed.success) throw invalid(); const row = parsed.data; own(row.tenant_id);
    return { id: row.id, documentId: row.knowledge_id, libraryId: row.knowledge_base_id, content: row.content, readable: row.is_enabled && row.index_status === "ready" && !gone(row.deleted_at),
      stamp: JSON.stringify([row.content_revision, row.updated_at, row.is_enabled, row.index_status, row.deleted_at]), position: row.chunk_index === undefined ? undefined : String(row.chunk_index) };
  };
  const list = async (path: string) => { const result = await request(path); if (!Array.isArray(result.data)) throw invalid(); return result; };
  return {
    async catalog() {
      const output = new Map<string, KnowledgeSource>();
      for (let page = 1; page <= 500; page++) {
        const result = await list(`/api/v1/knowledge-bases?page=${page}&page_size=100`);
        for (const row of result.data as unknown[]) { const item = library(row); if (output.has(item.id)) throw invalid(); output.set(item.id, item); }
        if (result.total === undefined || output.size >= result.total) return [...output.values()];
        if (!(result.data as unknown[]).length) throw invalid();
      }
      throw invalid();
    },
    library: getLibrary,
    async createLibrary(input) { const created = library((await request("/api/v1/knowledge-bases", json("POST", { ...input, type: "document" }))).data); if (!created.supported) throw invalid(); return created.id; },
    async patchLibrary(id, patch) { await request(`/api/v1/knowledge-bases/${pathId(id)}`, json("PATCH", patch)); },
    async duplicate(id) { const result = await request(`/api/v1/knowledge-bases/${pathId(id)}/duplicate`, json("POST"));
      const parsed = z.object({ source_id: z.literal(id), target_id: z.string(), knowledge_base: librarySchema }).safeParse(result.data);
      if (!parsed.success || parsed.data.target_id === id) throw invalid(); const target = library(parsed.data.knowledge_base); if (target.id !== parsed.data.target_id || !target.supported) throw invalid(); return target.id; },
    async documents(id, options = {}) {
      const page = options.page ?? 1, pageSize = options.pageSize ?? 20;
      const nativePage = async (nativeStatus: string | undefined, nativePage: number, size: number) => {
        const search = new URLSearchParams({ page: String(nativePage), page_size: String(size), sort_by: "updated_at", sort_order: "desc" });
        if (options.query) search.set("keyword", options.query);
        if (nativeStatus) search.set("parse_status", nativeStatus);
        const result = await list(`/api/v1/knowledge-bases/${pathId(id)}/knowledge?${search}`);
        if (result.total === undefined) throw invalid();
        const items = (result.data as unknown[]).map(document); if (items.some(row => row.libraryId !== id)) throw invalid();
        return { items: items.map(row => row.view), total: result.total };
      };
      const statuses = options.status === "processing" ? ["pending", "processing", "finalizing"] : options.status === "failed" ? ["failed", "cancelled"] : [options.status === "ready" ? "completed" : options.status];
      if (statuses.length === 1) return { ...await nativePage(statuses[0], page, pageSize), page, pageSize };
      const end = page * pageSize;
      const groups = await Promise.all(statuses.map(async status => {
        const items: KnowledgeDocument[] = []; let total = 0;
        for (let current = 1; current <= 500; current++) {
          const result = await nativePage(status, current, Math.min(100, end)); total = result.total; items.push(...result.items);
          if (items.length >= Math.min(total, end)) return { items, total };
          if (!result.items.length) throw invalid();
        }
        throw invalid();
      }));
      const items = groups.flatMap(group => group.items).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.id.localeCompare(b.id));
      return { items: items.slice((page - 1) * pageSize, end), total: groups.reduce((sum, group) => sum + group.total, 0), page, pageSize };
    },
    async document(id) { const row = document((await request(`/api/v1/knowledge/${pathId(id)}`)).data); if (row.view.id !== id) throw invalid(); return row; },
    async findDocumentInLibrary(libraryId, documentId) {
      // The scoped batch route propagates lookup errors and includes deleting rows.
      const { data } = await request(`/api/v1/knowledge/batch?ids=${pathId(documentId)}&kb_id=${pathId(libraryId)}`);
      if (!Array.isArray(data) || data.length > 1) throw invalid();
      if (!data.length) {
        // An empty result carries no tenant ID. Verify the bound library's workspace.
        await getLibrary(libraryId);
        return null;
      }
      const row = document(data[0]);
      if (row.view.id !== documentId || row.libraryId !== libraryId) throw invalid();
      return row;
    },
    async text(id) {
      const raw = documentSchema.safeParse((await request(`/api/v1/knowledge/${pathId(id)}`)).data); if (!raw.success || raw.data.id !== id) throw invalid();
      const current = document(raw.data);
      if (raw.data.type !== "manual") throw new KnowledgeError(422, "Only manual documents expose an editable source", "knowledge_text_not_editable");
      const metadata = z.object({ content: z.string(), version: z.number().int(), updated_at: z.string() }).safeParse(raw.data.metadata);
      if (!metadata.success) throw invalid();
      return { document: current, content: metadata.data.content, stamp: createHash("sha256").update(JSON.stringify([id, current.libraryId, current.stamp, metadata.data])).digest("hex") };
    },
    async chunks(id, page) { const result = await list(`/api/v1/chunks/${pathId(id)}?page=${page}&page_size=50`); if (result.total === undefined) throw invalid();
      const items = (result.data as unknown[]).map(chunk); if (items.some(row => row.documentId !== id)) throw invalid(); return { items, total: result.total }; },
    async chunk(id) { const row = chunk((await request(`/api/v1/chunks/by-id/${pathId(id)}`)).data); if (row.id !== id) throw invalid(); return row; },
    async search(id, query) {
      const result = await request(`/api/v1/knowledge-bases/${pathId(id)}/hybrid-search?resource_urls=handle`, json("POST", {
        query_text: query, disable_keywords_match: true, disable_vector_match: false, knowledge_base_ids: [id], match_count: 10, skip_context_enrichment: true,
      }));
      const parsed = matchSchema.safeParse(result.data);
      if (!parsed.success) throw invalid();
      return parsed.data.map(row => ({ id: row.id, documentId: row.knowledge_id, libraryId: row.knowledge_base_id ?? id, content: row.content, score: row.score }));
    },
    async upload(id, file, name, operationId) { const body = new FormData(); body.set("file", file); if (name) body.set("fileName", name); if (operationId) body.set("metadata", JSON.stringify({ _mothership_operation: operationId }));
      return document((await request(`/api/v1/knowledge-bases/${pathId(id)}/knowledge/file`, { method: "POST", body })).data); },
    async createText(id, title, content, operationId) { return document((await request(`/api/v1/knowledge-bases/${pathId(id)}/knowledge/manual`, json("POST", { title, content, status: "publish", ...(operationId ? { channel: "mothership:" + operationId } : {}) }))).data); },
    async createURL(id, url, operationId) { return document((await request(`/api/v1/knowledge-bases/${pathId(id)}/knowledge/url`, json("POST", { url, ...(operationId ? { channel: "mothership:" + operationId } : {}) }))).data); },
    async updateText(id, title, content) { return document((await request(`/api/v1/knowledge/manual/${pathId(id)}`, json("PUT", { title, content, status: "publish" }))).data); },
    async retry(id) { return document((await request(`/api/v1/knowledge/${pathId(id)}/reparse`, json("POST"))).data); },
    async deleteDocument(id) { await request(`/api/v1/knowledge/${pathId(id)}`, json("DELETE")); },
    async sso() { const result = await request("/api/v1/auth/oidc/config"); if (typeof result.enabled === "boolean") return result.enabled; throw invalid(); },
  };
}
