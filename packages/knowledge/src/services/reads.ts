import type { KnowledgeDocumentPage, KnowledgeDocumentPreview, KnowledgeSearchHit } from "../../contracts";
import { safeKnowledgeText } from "./text";
import { KnowledgeError, type EngineChunk, type EngineDocument, type KnowledgeEngine } from "../types";

type Check = () => Promise<void>;
const stale = () => new KnowledgeError(409, "Document or reference is no longer readable; refresh the source", "stale_reference");
const member = (document: EngineDocument, libraryId: string) => document.libraryId === libraryId && document.readable;
const valid = (chunk: EngineChunk, libraryId: string, documentId: string) => chunk.libraryId === libraryId && chunk.documentId === documentId && chunk.readable;

/** Reads current native rows before delivery; upstream search snippets and anonymous URLs are never trusted. */
export function createKnowledgeReader(engine: KnowledgeEngine) {
  return {
    async search(libraryId: string, query: string, check: Check): Promise<KnowledgeSearchHit[]> {
      await check();
      const candidates = await engine.search(libraryId, query), verified: { document: EngineDocument; chunk: EngineChunk; score?: number }[] = [];
      for (const candidate of candidates) {
        if (candidate.libraryId !== libraryId) continue;
        try {
          const document = await engine.document(candidate.documentId), chunk = await engine.chunk(candidate.id);
          if (!member(document, libraryId) || !valid(chunk, libraryId, document.view.id) || chunk.content !== candidate.content) continue;
          verified.push({ document, chunk, score: candidate.score });
        } catch (error) { if (!(error instanceof KnowledgeError && error.status === 404)) throw error; }
      }
      const output: KnowledgeSearchHit[] = [];
      for (const { document, chunk, score } of verified) {
        try {
          const currentDocument = await engine.document(document.view.id), currentChunk = await engine.chunk(chunk.id);
          if (!member(currentDocument, libraryId) || !valid(currentChunk, libraryId, document.view.id) || currentDocument.stamp !== document.stamp || currentChunk.stamp !== chunk.stamp || currentChunk.content !== chunk.content) continue;
          output.push({ id: "ref_" + Buffer.from(JSON.stringify([chunk.id, chunk.stamp])).toString("base64url"), documentId: document.view.id, title: safeKnowledgeText(document.view.title), content: safeKnowledgeText(chunk.content), position: chunk.position, score });
        } catch (error) { if (!(error instanceof KnowledgeError && error.status === 404)) throw error; }
      }
      await check(); return output;
    },
    async list(libraryId: string, options: { page?: number; pageSize?: number; query?: string; status?: string }, check: Check): Promise<KnowledgeDocumentPage> {
      await check(); const result = await engine.documents(libraryId, options); await check();
      return { ...result, items: result.items.map(document => ({ ...document, title: safeKnowledgeText(document.title) })) };
    },
    async read(libraryId: string, documentId: string, cursor: string | undefined, check: Check, referenceId?: string): Promise<KnowledgeDocumentPreview> {
      await check(); const document = await engine.document(documentId); if (!member(document, libraryId)) throw stale();
      let page = 1;
      if (cursor) {
        let parsed: unknown; try { parsed = JSON.parse(Buffer.from(cursor, "base64url").toString()); } catch { throw stale(); }
        if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== documentId || parsed[1] !== document.stamp || !Number.isInteger(parsed[2]) || parsed[2] < 1 || parsed[2] > 20_000) throw stale();
        page = parsed[2] as number;
      }
      let reference: [string, string] | undefined;
      if (referenceId) {
        try {
          const value: unknown = JSON.parse(Buffer.from(referenceId.startsWith("ref_") ? referenceId.slice(4) : "", "base64url").toString());
          if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || typeof value[1] !== "string") throw stale();
          reference = value as [string, string];
        } catch { throw stale(); }
      }
      const result = reference ? { items: [await engine.chunk(reference[0])], total: 1 } : await engine.chunks(documentId, page);
      const output: string[] = [];
      for (const row of result.items) {
        if (!valid(row, libraryId, documentId) || (reference && row.stamp !== reference[1])) throw stale();
        const current = await engine.chunk(row.id);
        if (!valid(current, libraryId, documentId) || row.stamp !== current.stamp || row.content !== current.content) throw stale();
        output.push(safeKnowledgeText(current.content));
      }
      const current = await engine.document(documentId);
      if (!member(current, libraryId) || current.stamp !== document.stamp) throw stale();
      await check();
      return { document: { ...document.view, title: safeKnowledgeText(document.view.title) }, content: output.join("\n\n"),
        ...(!reference && page * 50 < result.total ? { nextCursor: Buffer.from(JSON.stringify([documentId, document.stamp, page + 1])).toString("base64url") } : {}) };
    },
  };
}
