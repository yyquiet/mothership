import { expect, test } from "bun:test";
import { createDshIntegration } from "@mothership/dsh-integration";
import { readManifest } from "../../../packages/dsh-integration/image/managed.mjs";

const scope = { organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() };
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
  return createDshIntegration({
    access: async (request) => request.headers.get("authorization") === `Bearer ${workspaceToken}` ? scope : null,
    models, agents: { roster }, skills: { current: async () => [] }, mcp: { current: async () => [] },
  });
}

function manifestRequest(token = workspaceToken) {
  return new Request("http://localhost/api/runtime/manifest", { headers: { Authorization: `Bearer ${token}` } });
}

function modelRow({ resource, version }) {
  return { id: version.id, key: resource.key, name: resource.name, number: version.number, contextWindow: 64000 };
}

test("authenticated manifests issue one virtual key for current and Agent-pinned models", async () => {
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
  expect(calls[0][0]).toBe(scope);
  expect(calls[0][1]).toBe(request);
  const manifest = await response.json();
  expect(manifest.defaultModel).toBe(current.version.id);
  expect(manifest.models).toEqual([current, pinned]
    .map((model) => ({ ...modelRow(model), credential: virtualKey }))
    .sort((first, second) => first.id.localeCompare(second.id)));
  expect(manifest.agents[0].definition.model).toBe(pinned.version.id);
});

test("an Agent-pinned model receives a virtual key without becoming the native default", async () => {
  const pinned = modelPublication("pinned-model");
  const preset = publication("agent", "agent", { model: pinned.version.id, description: "Agent", instructions: "Test instructions" });
  const app = createManifestApp({ current: async () => [], runtime: async () => ({ key: virtualKey }) },
    async () => [{ ...preset, current: false, model: pinned, skills: [], mcp: [] }]);

  const manifest = await (await app.handle(manifestRequest())).json();
  expect(manifest.defaultModel).toBeNull();
  expect(manifest.models).toEqual([{ ...modelRow(pinned), credential: virtualKey }]);
});

test("denied and empty manifests do not request credentials, and legacy models do not gain a credential field", async () => {
  const app = createManifestApp({ current: async () => [], runtime: async () => { throw new Error("Unexpected key issuance"); } });
  expect((await app.handle(manifestRequest("invalid-token"))).status).toBe(403);
  const empty = await app.handle(manifestRequest());
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ format: 1, defaultModel: null, models: [], skills: [], mcp: [], agents: [] });

  const legacyModel = modelPublication("legacy-model");
  const legacy = await createManifestApp({ current: async () => [legacyModel] }).handle(manifestRequest());
  expect((await legacy.json()).models).toEqual([modelRow(legacyModel)]);
});

test("reads legacy and virtual model rows but rejects malformed bearer credentials", async () => {
  const row = modelRow(modelPublication("probe"));
  const manifest = { format: 1, defaultModel: row.id, models: [row], skills: [], mcp: [], agents: [] };
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(manifest) });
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
