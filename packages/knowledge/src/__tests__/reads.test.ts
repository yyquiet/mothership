import { afterEach, expect, test } from "bun:test";
import { createWeKnoraEngine } from "../adapters/weknora";
import { createKnowledgeReader } from "../services/reads";
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));
const doc = { id: "doc-a", knowledge_base_id: "kb-a", tenant_id: 7, type: "manual", title: "Title", parse_status: "completed", enable_status: "enabled", updated_at: "2026-11-30T00:00:00Z" };
const chunk = { id: "chunk-a", knowledge_id: "doc-a", knowledge_base_id: "kb-a", tenant_id: 7, content: "content", is_enabled: true, index_status: "ready", content_revision: 0, updated_at: "2026-11-30T00:00:00Z" };
function reader(options: { result?: object; document?: object; currentChunk?: object; after?: () => void } = {}) {
  server = Bun.serve({ port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith("hybrid-search")) return Response.json({ success: true, data: [{ id: "chunk-a", knowledge_id: "doc-a", knowledge_base_id: "kb-a", content: "content", ...options.result }] });
    if (path.startsWith("/api/v1/knowledge/")) return Response.json({ success: true, data: { ...doc, ...options.document } });
    options.after?.();
    return Response.json({ success: true, data: { ...chunk, ...options.currentChunk } });
  } });
  return createKnowledgeReader(createWeKnoraEngine({ baseURL: new URL(server.url), key: "secret", instanceId: "local", workspaceId: "7", frontendURL: new URL("https://native.example") }));
}
test("search discards cross-library, deleted/processing document and stale or disabled chunk matches", async () => {
  for (const options of [{ result: { knowledge_base_id: "kb-other" } }, { document: { knowledge_base_id: "kb-other" } }, { document: { parse_status: "processing" } }, { currentChunk: { content: "new content" } }, { currentChunk: { is_enabled: false } }, { currentChunk: { index_status: "processing" } }]) {
    const reads = reader(options); expect(await reads.search("kb-a", "needle", async () => {})).toEqual([]); server?.stop(true);
  }
});
test("search removes source URLs and checks access again after upstream returns", async () => {
  const content = "safe ![image](https://upstream/private?token=x) https://upstream/file?token=x";
  const reads = reader({ result: { content }, currentChunk: { content } });
  const result = await reads.search("kb-a", "needle", async () => {});
  expect(result).toHaveLength(1); expect(JSON.stringify(result)).not.toContain("token=x");
  server?.stop(true);
  let allowed = true;
  const denied = reader({ after: () => { allowed = false; } });
  await expect(denied.search("kb-a", "needle", async () => { if (!allowed) throw new Error("revoked"); })).rejects.toThrow("revoked");
});
test("historical search references reject a native chunk that changed under the same ID", async () => {
  const reads = reader(), hits = await reads.search("kb-a", "needle", async () => {}), reference = hits[0]!.id;
  server?.stop(true);
  const changed = reader({ currentChunk: { content_revision: 1, content: "new content" } });
  await expect(changed.read("kb-a", "doc-a", undefined, async () => {}, reference)).rejects.toThrow("no longer readable");
});
