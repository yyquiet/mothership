import { afterEach, describe, expect, test } from "bun:test";
import { createWeKnoraEngine } from "../adapters/weknora";
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });
const kb = (id = "kb-a") => ({ id, name: "Native title", description: "Description", type: "document", tenant_id: 7,
  embedding_model_id: "embed", chunking_config: { chunk_size: 512, chunk_overlap: 50 }, knowledge_count: 2, processing_count: 1 });
const deletingDocument = { id: "doc-a", knowledge_base_id: "kb-a", tenant_id: 7, type: "file",
  parse_status: "deleting", enable_status: "enabled", updated_at: "2026-11-30T01:00:00Z" };
function fixture(handler: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ port: 0, fetch: handler }); servers.push(server);
  return createWeKnoraEngine({ baseURL: new URL(server.url), key: "private-key", instanceId: "local", workspaceId: "7", frontendURL: new URL("https://native.example") });
}
const json = (data: unknown, extra = {}) => Response.json({ success: true, data, ...extra });
describe("fixed WeKnora HTTP boundary", () => {
  test("creates an empty document library using native defaults without copying a template", async () => {
    let input: unknown;
    const engine = fixture(async request => {
      expect(new URL(request.url).pathname).toBe("/api/v1/knowledge-bases");
      expect(request.method).toBe("POST");
      input = await request.json();
      return json(kb("native-default"));
    });
    expect(await engine.createLibrary({ name: "Default library", description: "Description" })).toBe("native-default");
    expect(input).toEqual({ name: "Default library", description: "Description", type: "document" });
  });
  test("reads paginated catalog, exposes only safe current configuration and owned workspace", async () => {
    const engine = fixture(request => {
      expect(request.headers.get("X-API-Key")).toBe("private-key");
      const page = new URL(request.url).searchParams.get("page");
      return json([{ ...kb(page === "2" ? "kb-b" : "kb-a"), api_key: "secret", storage_config: { secret: "secret" } }], { total: 2, page: Number(page), page_size: 1 });
    });
    const result = await engine.catalog();
    expect(result.map(row => row.id)).toEqual(["kb-a", "kb-b"]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  test("uses only supplied basic PATCH fields and duplicate with no content copy", async () => {
    const calls: { method: string; path: string; body: string }[] = [];
    const engine = fixture(async request => {
      calls.push({ method: request.method, path: new URL(request.url).pathname, body: await request.text() });
      return new URL(request.url).pathname.endsWith("duplicate") ? json({ source_id: "kb-a", target_id: "kb-b", knowledge_base: kb("kb-b") }) : json(kb());
    });
    await engine.patchLibrary("kb-a", { description: "" });
    expect(await engine.duplicate("kb-a")).toBe("kb-b");
    expect(calls).toEqual([{ method: "PATCH", path: "/api/v1/knowledge-bases/kb-a", body: '{"description":""}' }, { method: "POST", path: "/api/v1/knowledge-bases/kb-a/duplicate", body: "" }]);
  });
  test("rejects malformed, foreign workspace and upstream errors without secret echoes", async () => {
    for (const data of [{ id: "kb-a" }, { ...kb(), tenant_id: 8 }]) {
      const engine = fixture(() => json(data));
      await expect(engine.library("kb-a")).rejects.toThrow();
    }
    const engine = fixture(() => Response.json({ error: "private-key https://private" }, { status: 500 }));
    await expect(engine.library("kb-a")).rejects.toThrow("Knowledge engine unavailable");
  });
  test("finds a deleting document by exact ID within the bound library", async () => {
    const engine = fixture(request => {
      const url = new URL(request.url);
      expect(request.method).toBe("GET");
      expect(url.pathname).toBe("/api/v1/knowledge/batch");
      expect([...url.searchParams]).toEqual([["ids", "doc-a"], ["kb_id", "kb-a"]]);
      return json([deletingDocument]);
    });
    expect(await engine.findDocumentInLibrary("kb-a", "doc-a"))
      .toMatchObject({ libraryId: "kb-a", readable: false, view: { id: "doc-a", status: "deleting" } });
  });
  test("accepts an empty batch only when the library still belongs to the configured workspace", async () => {
    let nativeLibrary = kb();
    const engine = fixture(request => {
      const path = new URL(request.url).pathname;
      if (path === "/api/v1/knowledge/batch") return json([]);
      expect(path).toBe("/api/v1/knowledge-bases/kb-a");
      return json(nativeLibrary);
    });
    expect(await engine.findDocumentInLibrary("kb-a", "doc-a")).toBeNull();
    nativeLibrary = { ...kb(), tenant_id: 8 };
    await expect(engine.findDocumentInLibrary("kb-a", "doc-a")).rejects.toMatchObject({ code: "invalid_upstream_response" });
    nativeLibrary = kb("kb-b");
    await expect(engine.findDocumentInLibrary("kb-a", "doc-a")).rejects.toMatchObject({ code: "invalid_upstream_response" });
  });
  test("failed or invalid batch responses cannot confirm document absence", async () => {
    for (const status of [404, 403, 500]) {
      const engine = fixture(() => Response.json({ success: false }, { status }));
      await expect(engine.findDocumentInLibrary("kb-a", "doc-a")).rejects.toThrow();
    }
    for (const data of [null, [deletingDocument, deletingDocument], [{ ...deletingDocument, id: "other" }],
      [{ ...deletingDocument, knowledge_base_id: "kb-b" }], [{ ...deletingDocument, tenant_id: 8 }]]) {
      const engine = fixture(() => json(data));
      await expect(engine.findDocumentInLibrary("kb-a", "doc-a")).rejects.toMatchObject({ code: "invalid_upstream_response" });
    }
  });
  test("semantic search explicitly disables keywords and limits the upstream to one library", async () => {
    let body: unknown;
    const engine = fixture(async request => { body = await request.json(); return json([]); });
    expect(await engine.search("kb-a", "needle")).toEqual([]);
    expect(body).toEqual({ query_text: "needle", disable_keywords_match: true, disable_vector_match: false, knowledge_base_ids: ["kb-a"], match_count: 10, skip_context_enrichment: true });
  });
});
test("OIDC public config uses v0.9.1 top-level enabled rather than pretending data contains it", async () => {
  const engine = fixture(() => Response.json({ success: true, enabled: true, provider_display_name: "Company" }));
  expect(await engine.sso()).toBe(true);
});
test("manual editing reads the exact native Markdown metadata with an independent content stamp", async () => {
  const content = "# Heading\n\n[link](https://example.test/path)\n\n![image](resource://private/image)\n\nrepeated paragraph";
  const engine = fixture(() => json({ id: "doc-a", knowledge_base_id: "kb-a", tenant_id: 7, type: "manual", title: "Original", parse_status: "completed", enable_status: "enabled", updated_at: "2026-11-30T01:00:00Z", metadata: { content, format: "markdown", version: 3, updated_at: "2026-11-30T01:00:00Z", status: "publish" } }));
  const original = await engine.text("doc-a");
  expect(original.content).toBe(content); expect(original.stamp).toBeTruthy();
});
test.each(["failed", "cancelled"])("projects %s without forwarding provider diagnostics", async stage => {
  const engine = fixture(() => json({ id: "doc", knowledge_base_id: "kb-a", tenant_id: 7, type: "file",
    parse_status: stage, enable_status: "enabled", updated_at: "today", error_message: "private-marker" }));
  const { view } = await engine.document("doc");
  expect(view).toMatchObject({ status: "failed", stage, canRetry: true, errorCode: "KNOWLEDGE_DOCUMENT_PROCESSING_" + stage.toUpperCase() });
  expect(JSON.stringify(view)).not.toContain("private-marker");
});

test("normalized processing and failed filters include all native states with a real combined total and pagination", async () => {
  const states = ["pending", "processing", "finalizing", "completed", "failed", "cancelled", "deleting"];
  const engine = fixture(request => {
    const url = new URL(request.url), filter = url.searchParams.get("parse_status");
    const rows = states.filter(status => !filter || status === filter).map(status => ({ id: "doc-" + status, knowledge_base_id: "kb-a", tenant_id: 7, type: "file", title: status, parse_status: status, enable_status: "enabled", updated_at: "2026-11-30T00:00:00Z" }));
    return json(rows, { total: rows.length });
  });
  const processing = await engine.documents("kb-a", { status: "processing", page: 2, pageSize: 2 });
  expect(processing.total).toBe(3); expect(processing.items).toHaveLength(1); expect(processing.items[0]?.status).toBe("processing");
  const failed = await engine.documents("kb-a", { status: "failed", pageSize: 1 });
  expect(failed.total).toBe(2); expect(failed.items).toHaveLength(1); expect(failed.items[0]?.status).toBe("failed");
});
