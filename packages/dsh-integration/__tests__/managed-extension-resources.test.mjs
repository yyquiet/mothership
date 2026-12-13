import { expect, test } from "bun:test";
import { readManifest } from "../image/managed.mjs";

test("managed clients opt in and reject an extension version missing from its exact Agent tool set", async () => {
  const tool = { id: crypto.randomUUID(), key: "report", name: "Report", kind: "extensionResource", number: 1 };
  const agent = { id: crypto.randomUUID(), key: "writer", name: "Writer", number: 1, current: true,
    definition: { description: "Report", instructions: "Generate a report", extensionResources: [tool.id] }, mcp: [tool] };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (request.headers.get("X-Mothership-Extension-Resources") !== "1") return new Response(null, { status: 400 });
    return Response.json({ requestId: crypto.randomUUID(), data: {
      format: 1, defaultModel: null, models: [], directSkillIds: [], skills: [], mcp: [tool], agents: [agent],
    } });
  } });
  const read = () => readManifest(server.url, "fixture", new AbortController().signal);
  try {
    expect((await read()).manifest.agents[0].definition.extensionResources).toEqual([tool.id]);
    for (const ids of [[], [crypto.randomUUID()], [tool.id, tool.id]]) {
      agent.definition.extensionResources = ids;
      await expect(read()).rejects.toThrow("Invalid Agent definition");
    }
    agent.definition.extensionResources = [tool.id];
    agent.mcp = [{ ...tool, kind: "knowledge" }];
    await expect(read()).rejects.toThrow("Invalid Agent definition");
    agent.mcp = [{ ...tool, kind: "other" }];
    await expect(read()).rejects.toThrow("Invalid MCP proxy kind");
  } finally { server.stop(true); }
});
