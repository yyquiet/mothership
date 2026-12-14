import { expect, test } from "bun:test";
import { createManifestService } from "../services/manifest";

test("model manifests preserve declared image capability without exposing private provider fields", async () => {
  const definitions = [true, false, undefined].map(supportsImages => ({
    alias: "gateway-alias", contextWindow: 65536, supportsImages,
    baseURL: "https://private-provider.example", apiKey: "private-provider-key",
  }));
  const manifest = createManifestService({
    models: { current: async () => definitions.map((definition, index) => ({
      resource: { id: `model-${index}`, key: `gateway-${index}`, name: `Model ${index}`, kind: "model" as const,
        organizationId: "org", updatedAt: new Date() },
      version: { id: `model-${index}`, resourceId: `model-${index}`, number: 2, definition,
        publishedAt: new Date(), withdrawnAt: null },
    })) },
    skills: { current: async () => [] }, mcp: { current: async () => [] }, agents: { roster: async () => [] },
  });
  const result = await manifest({ workspaceSource: "cloud", workspaceId: "workspace", organizationId: "org", memberId: "member" });
  expect(result.models).toEqual([
    { id: "model-0", key: "gateway-0", name: "Model 0", number: 2, contextWindow: 65536, supportsImages: true },
    { id: "model-1", key: "gateway-1", name: "Model 1", number: 2, contextWindow: 65536, supportsImages: false },
    { id: "model-2", key: "gateway-2", name: "Model 2", number: 2, contextWindow: 65536 },
  ]);
});
