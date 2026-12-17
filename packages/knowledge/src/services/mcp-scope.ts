import { z } from "zod";
import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { KnowledgeError, type EngineChunk, type EngineDocument, type KnowledgeEngine } from "../types";
import { safeKnowledgeText } from "./text";

export const knowledgeMcpTools = ["list_knowledge_bases", "search_knowledge", "list_documents", "read_document"] as const;
export type KnowledgeMcpTool = typeof knowledgeMcpTools[number];
const nativeId = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/);
const object = z.record(z.string(), z.unknown());
const rows = z.array(object).max(100);
const invalid = () => new KnowledgeError(403, "Knowledge request is outside this library or its source changed", "knowledge_scope_invalid");

function safeValue(value: unknown): unknown {
  if (typeof value === "string") return safeKnowledgeText(value).replace(/\/r\/[A-Za-z0-9._-]+/g, "[资源链接已移除]");
  if (Array.isArray(value)) return value.map(safeValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !["resource_references", "images"].includes(key))
    .map(([key, item]) => [safeKnowledgeText(key), safeValue(item)]));
  return value;
}

/** Enforces one platform binding around official tool arguments and structured output, without executing retrieval. */
export function createKnowledgeMcpScope(engine: KnowledgeEngine, libraryId: string, libraryName: string) {
  const documents = new Map<string, { document: EngineDocument; ready: boolean }>();
  const chunks = new Map<string, EngineChunk>();
  let requestedDocument: string | undefined;
  const selector = (value: unknown) => value === libraryId || typeof value === "string" && value.trim().toLocaleLowerCase() === libraryName.trim().toLocaleLowerCase();
  async function document(id: unknown, ready: boolean) {
    const key = nativeId.parse(id), value = await engine.document(key), previous = documents.get(key);
    if (value.libraryId !== libraryId || value.view.id !== key || ready && !value.readable || previous && previous.document.stamp !== value.stamp) throw invalid();
    documents.set(key, { document: value, ready: ready || previous?.ready || false });
    return value;
  }
  async function chunk(row: Record<string, unknown>, documentId?: string) {
    const id = nativeId.parse(row.chunk_id), owner = nativeId.parse(row.knowledge_id);
    if (documentId && owner !== documentId) throw invalid();
    await document(owner, true);
    const value = await engine.chunk(id);
    if (value.libraryId !== libraryId || value.documentId !== owner || !value.readable || typeof row.content !== "string" || safeKnowledgeText(value.content) !== safeKnowledgeText(row.content)) throw invalid();
    const previous = chunks.get(id);
    if (previous && previous.stamp !== value.stamp) throw invalid();
    chunks.set(id, value);
  }
  async function verify() {
    await Promise.all([...documents].map(async ([id, before]) => {
      const current = await engine.document(id);
      if (current.libraryId !== libraryId || current.stamp !== before.document.stamp || before.ready && !current.readable) throw invalid();
    }));
    await Promise.all([...chunks].map(async ([id, before]) => {
      const current = await engine.chunk(id);
      if (current.libraryId !== libraryId || current.documentId !== before.documentId || !current.readable || current.stamp !== before.stamp || current.content !== before.content) throw invalid();
    }));
  }
  return {
    /** Rejects explicit foreign selectors and inserts the trusted single-library scope. */
    async arguments(name: KnowledgeMcpTool, input: Record<string, unknown>) {
      const args = { ...input };
      if (name === "search_knowledge") {
        if (args.knowledge_base_ids !== undefined && !z.array(z.string()).max(100).parse(args.knowledge_base_ids).every(selector)) throw invalid();
        if (args.mode !== undefined && args.mode !== "semantic") throw new KnowledgeError(422, "Only semantic knowledge retrieval is enabled", "knowledge_search_unsupported");
        args.knowledge_base_ids = [libraryId]; args.mode = "semantic";
        if (args.knowledge_ids !== undefined) for (const id of z.array(nativeId).min(1).max(100).parse(args.knowledge_ids)) await document(id, true);
      } else if (name === "list_documents") {
        if (args.knowledge_base_id !== undefined && !selector(args.knowledge_base_id)) throw invalid();
        args.knowledge_base_id = libraryId;
      } else if (name === "read_document") { requestedDocument = nativeId.parse(args.knowledge_id); await document(requestedDocument, true); }
      return args;
    },
    /** Checks native identities and current source markers, then removes bearer resource links. */
    async result(name: KnowledgeMcpTool, result: CallToolResult): Promise<CallToolResult> {
      if (result.isError) return { isError: true, content: result.content.filter(part => part.type === "text").map(part => ({ type: "text" as const, text: String(safeValue(part.text)) })) };
      let data = result.structuredContent;
      if (!data) {
        const text = result.content.find(part => part.type === "text");
        if (!text || text.type !== "text") throw invalid();
        data = object.parse(JSON.parse(text.text));
      }
      const value = object.parse(data);
      if (name === "list_knowledge_bases") {
        const allowed = z.array(object).max(10_000).parse(value.knowledge_bases).filter(row => row.id === libraryId);
        if (allowed.length !== 1) throw invalid();
        value.knowledge_bases = allowed; value.total = 1;
      } else if (name === "search_knowledge") {
        if (value.mode !== "semantic" || !z.array(z.string()).parse(value.knowledge_base_ids).every(id => id === libraryId)) throw invalid();
        if (value.kb_counts && Object.keys(object.parse(value.kb_counts)).some(id => id !== libraryId)) throw invalid();
        for (const row of rows.parse(value.results)) {
          if (row.knowledge_base_id !== libraryId) throw invalid();
          await chunk(row);
        }
      } else if (name === "list_documents") {
        if (value.knowledge_base_id !== libraryId) throw invalid();
        await Promise.all(rows.parse(value.documents).map(row => document(row.id, false)));
      } else {
        if (value.knowledge_base_id !== libraryId) throw invalid();
        const owner = nativeId.parse(value.knowledge_id);
        if (owner !== requestedDocument) throw invalid();
        await document(owner, true);
        for (const row of rows.parse(value.chunks)) await chunk(row, owner);
      }
      await verify();
      const safe = object.parse(safeValue(value));
      // The official structured result is authoritative; never forward unverified duplicate prose or binary blocks.
      return { content: [{ type: "text", text: JSON.stringify(safe) }], structuredContent: safe };
    },
  };
}
