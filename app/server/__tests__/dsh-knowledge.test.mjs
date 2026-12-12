import { expect, test } from "bun:test";
import { readManifest } from "../../../packages/dsh-integration/image/managed.mjs";

const tool = { id: "10000000-0000-4000-8000-000000000001", key: "tool", name: "Tool", number: 1 };
const library = { id: "20000000-0000-4000-8000-000000000002", key: "library", name: "Live library", number: 1, kind: "knowledge" };
const base = () => ({ format: 1, defaultModel: null, models: [], directSkillIds: [], skills: [], mcp: [library], agents: [{
  id: "30000000-0000-4000-8000-000000000003", key: "helper", name: "Helper", number: 1, current: true,
  definition: { description: "Helper", instructions: "Use selected sources", skills: [], mcp: [tool.id], knowledge: [library.id] },
  mcp: [tool, library],
}] });

async function read(value) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: value, requestId: crypto.randomUUID() }) });
  try { return await readManifest(server.url, "workspace-token", AbortSignal.timeout(1000)); }
  finally { await server.stop(true); }
}

test("DSH retains the separate knowledge binding roster for the selected Agent", async () => {
  const { manifest } = await read(base());
  expect(manifest.agents[0].definition.knowledge).toEqual([library.id]);
  expect(manifest.agents[0].definition.mcp).toEqual([tool.id]);
  expect(manifest.mcp[0].kind).toBe("knowledge");
});

test("DSH rejects a knowledge binding disguised as a normal MCP or attached to both rosters", async () => {
  const disguised = base();
  disguised.agents[0].mcp[1] = { ...library, kind: "mcp" };
  await expect(read(disguised)).rejects.toThrow("Agent");
  const duplicate = base();
  duplicate.agents[0].definition.mcp.push(library.id);
  await expect(read(duplicate)).rejects.toThrow("Agent");
});

test("DSH refuses unknown proxy kinds instead of treating them as arbitrary runtime endpoints", async () => {
  const value = base();
  value.agents = [];
  value.mcp[0] = { ...library, kind: "unknown" };
  await expect(read(value)).rejects.toThrow("MCP");
});
