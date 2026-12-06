import { expect, test } from "bun:test";
import { readManifest } from "../image/managed.mjs";

test("runtime manifest image capability accepts booleans and legacy omission, and rejects malformed claims", async () => {
  const row = { id: crypto.randomUUID(), key: "image-model", name: "Image model", number: 1, contextWindow: 65536 };
  let model = row;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({
    format: 1, defaultModel: row.id, models: [model], directSkillIds: [], skills: [], mcp: [], agents: [],
  }) });
  const read = () => readManifest(server.url, "fixture", new AbortController().signal);
  try {
    for (const supportsImages of [true, false, undefined]) {
      model = { ...row, ...(supportsImages === undefined ? {} : { supportsImages }) };
      expect((await read()).manifest.models[0]).toEqual(model);
    }
    for (const supportsImages of ["true", 1, null, [], {}]) {
      model = { ...row, supportsImages };
      await expect(read()).rejects.toThrow("Invalid model image capability");
    }
  } finally { server.stop(true); }
});
