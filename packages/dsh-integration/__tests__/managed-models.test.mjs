import { expect, test } from "bun:test";
import { readManifest } from "../image/managed.mjs";

test("runtime manifest image capability accepts booleans and legacy omission, and rejects malformed claims", async () => {
  const row = { id: crypto.randomUUID(), key: "image-model", name: "Image model", number: 1, contextWindow: 65536 };
  let model = row;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ requestId: crypto.randomUUID(), data: {
    format: 1, defaultModel: row.id, models: [model], directSkillIds: [], skills: [], mcp: [], agents: [],
  } }) });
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

test("manifest sync ignores request IDs but detects changed versions and rejects unwrapped content", async () => {
  const model = { id: crypto.randomUUID(), key: "model", name: "Model", number: 1 };
  const manifest = { format: 1, defaultModel: model.id, models: [model], directSkillIds: [], skills: [], mcp: [], agents: [] };
  let status = 200, legacy = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname !== "/api/v1/runtime/manifest") return new Response(null, { status: 404 });
    if (status !== 200) return new Response(null, { status });
    return Response.json(legacy ? manifest : { requestId: crypto.randomUUID(), data: manifest });
  } });
  const read = (local = false) => readManifest(server.url, "fixture", new AbortController().signal, local);
  try {
    const first = await read();
    expect((await read()).digest).toBe(first.digest);
    model.number++;
    expect((await read()).digest).not.toBe(first.digest);
    legacy = true;
    await expect(read()).rejects.toThrow("Invalid Mothership API response");
    status = 401;
    await expect(read()).rejects.toThrow("Managed configuration unavailable");
    expect((await read(true)).digest).toBe("denied");
    status = 403;
    expect((await read()).digest).toBe("denied");
  } finally { server.stop(true); }
});
