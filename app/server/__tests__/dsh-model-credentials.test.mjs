import { expect, test } from "bun:test";
import { createDshIntegration } from "@mothership/dsh-integration";
import { createApp } from "../app";
import { readManifest } from "../../../packages/dsh-integration/image/managed.mjs";

const scope = { organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() };
const workspace = { ...scope, workspaceSource: "cloud", workspaceId: crypto.randomUUID() };
const workspaceToken = "workspace-test-token";
const virtualKey = "sk-workspace-test-key";

function publication(key, kind, definition) {
  const resourceId = crypto.randomUUID();
  const updatedAt = new Date();
  return {
    resource: { id: resourceId, organizationId: scope.organizationId, kind, key, name: key, audience: null, updatedAt },
    version: { id: crypto.randomUUID(), resourceId, number: 1, definition, publishedAt: updatedAt, withdrawnAt: null },
  };
}

function modelPublication(key) {
  return publication(key, "model", {
    contextWindow: 64000, alias: "private-alias", apiKey: "upstream-test-key",
    masterKey: "gateway-test-master-key", baseURL: "https://private-provider.invalid/",
  });
}

function createManifestApp(models, roster = async () => []) {
  return createApp(createDshIntegration({
    access: async (request) => request.headers.get("authorization") === `Bearer ${workspaceToken}` ? workspace : null,
    models, agents: { roster }, skills: { current: async () => [] }, mcp: { current: async () => [] },
  }));
}

function manifestRequest(token = workspaceToken) {
  return new Request("http://localhost/api/v1/runtime/manifest", { headers: { Authorization: `Bearer ${token}` } });
}

function modelRow({ resource, version }) {
  return { id: version.id, key: resource.key, name: resource.name, number: version.number, contextWindow: 64000 };
}

test("authenticated manifests issue one virtual key only for current models", async () => {
  const current = modelPublication("default-model");
  const pinned = modelPublication("pinned-model");
  const preset = publication("agent", "agent", { model: pinned.version.id, description: "Agent", instructions: "Test instructions" });
  const request = manifestRequest();
  const calls = [];
  const app = createManifestApp({
    current: async () => [current],
    runtime: async (...args) => { calls.push(args); return { key: virtualKey }; },
  }, async () => [{ ...preset, current: true, model: pinned, skills: [], mcp: [] }]);

  const response = await app.handle(request);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toEqual(scope);
  expect(calls[0][1]).toBe(request);
  const { data: manifest, requestId } = await response.json();
  expect(requestId).toBe(response.headers.get("X-Request-Id"));
  expect(manifest.defaultModel).toBe(current.version.id);
  expect(manifest.models).toEqual([{ ...modelRow(current), credential: virtualKey }]);
  expect(manifest.agents[0].definition).toEqual({ description: "Agent", instructions: "Test instructions", skills: [], mcp: [] });
});

test("an obsolete Agent model pin cannot obtain a virtual key", async () => {
  const pinned = modelPublication("pinned-model");
  const preset = publication("agent", "agent", { model: pinned.version.id, description: "Agent", instructions: "Test instructions" });
  const app = createManifestApp({ current: async () => [], runtime: async () => { throw new Error("Unexpected key issuance"); } },
    async () => [{ ...preset, current: false, model: pinned, skills: [], mcp: [] }]);

  const { data: manifest } = await (await app.handle(manifestRequest())).json();
  expect(manifest.defaultModel).toBeNull();
  expect(manifest.models).toEqual([]);
});

test("denied and empty manifests do not request credentials, and legacy models do not gain a credential field", async () => {
  const app = createManifestApp({ current: async () => [], runtime: async () => { throw new Error("Unexpected key issuance"); } });
  expect((await app.handle(manifestRequest("invalid-token"))).status).toBe(403);
  const empty = await app.handle(manifestRequest());
  expect(empty.status).toBe(200);
  expect((await empty.json()).data).toEqual({ format: 1, defaultModel: null, models: [], directSkillIds: [], skills: [], mcp: [], agents: [] });

  const legacyModel = modelPublication("legacy-model");
  const legacy = await createManifestApp({ current: async () => [legacyModel] }).handle(manifestRequest());
  expect((await legacy.json()).data.models).toEqual([modelRow(legacyModel)]);
});

test("reads legacy and virtual model rows but rejects malformed bearer credentials", async () => {
  const row = modelRow(modelPublication("probe"));
  const manifest = { format: 1, defaultModel: row.id, models: [row], skills: [], mcp: [], agents: [] };
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: manifest, requestId: crypto.randomUUID() }) });
  const read = () => readManifest(upstream.url, workspaceToken, AbortSignal.timeout(1000));
  try {
    expect((await read()).manifest.models).toEqual([row]);
    manifest.models = [{ ...row, credential: virtualKey }];
    expect((await read()).manifest.models).toEqual(manifest.models);
    for (const credential of [null, 42, "", " ", "Bearer fake", "sk-key\r\n", "sk-key:secret"]) {
      manifest.models = [{ ...row, credential }];
      await expect(read()).rejects.toThrow("Invalid model credential");
    }
  } finally { await upstream.stop(true); }
});

test("manifest parsing never promotes historical Skills or MCP versions into the direct directory", async () => {
  const direct = modelRow(publication("direct", "skill", {}));
  const historical = modelRow(publication("historical", "skill", {}));
  const remote = modelRow(publication("tool", "mcp", {}));
  const profile = { ...modelRow(publication("agent", "agent", {})), current: false, mcp: [remote],
    definition: { description: "Historical agent", instructions: "Test", skills: [historical.id],
      mcp: [remote.id], model: crypto.randomUUID() } };
  const manifest = { format: 1, defaultModel: null, models: [], skills: [direct, historical],
    directSkillIds: [direct.id], mcp: [], agents: [profile] };
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: manifest, requestId: crypto.randomUUID() }) });
  const read = async () => (await readManifest(upstream.url, workspaceToken, AbortSignal.timeout(1000))).manifest;
  try {
    expect((await read()).directSkillIds).toEqual([direct.id]);
    expect((await read()).mcp).toEqual([]);
    expect((await read()).agents[0].definition).not.toHaveProperty("model");
    manifest.directSkillIds = [crypto.randomUUID()];
    await expect(read()).rejects.toThrow("Invalid direct Skill roster");
    manifest.directSkillIds = [];
    profile.definition.mcp = [];
    await expect(read()).rejects.toThrow("Invalid Agent definition");
  } finally { await upstream.stop(true); }
});

test("managed DSH reads the assembled runtime endpoint and refreshes when the published version changes", async () => {
  let current = modelPublication("model");
  const app = createManifestApp({ current: async () => [current] });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const read = () => readManifest(server.url, workspaceToken, AbortSignal.timeout(1000));
  try {
    const first = await read();
    expect(first.manifest.models).toEqual([modelRow(current)]);
    expect((await read()).digest).toBe(first.digest);
    current = modelPublication("model");
    expect((await read()).digest).not.toBe(first.digest);
  } finally { await server.stop(true); }
});
