import { replaceGrants } from "@mothership/authorization/acl";
import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import { createDshIntegration } from "@mothership/dsh-integration";
import { gatewayModel } from "../../../packages/models/db/schema";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("DSH image capability comes from the active model config, never an unenabled candidate", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const fixture = await enterpriseFixture(isolated.db);
  const config = { protocol: "openai" as const, baseURL: "https://private-provider.example/v1", model: "private-upstream-id",
    contextWindow: 65536, inputCostPerMillion: 1, outputCostPerMillion: 3, supportsTools: true, supportsImages: true };
  const records = [true, false].map((supportsImages, index) => ({
    id: crypto.randomUUID(), name: `Model ${index}`, alias: `gateway-${index}`, enabled: true,
    revision: 4, activeRevision: 3,
    config: { ...config, contextWindow: 131072, supportsImages: !supportsImages },
    activeConfig: { ...config, supportsImages }, apiKey: "unused-candidate-key", activeApiKey: "unused-active-key",
  }));
  await isolated.db.insert(gatewayModel).values(records);
  for (const row of records) await replaceGrants(isolated.db, "model", row.id, { organizationIds: [fixture.scope.organizationId], userIds: [] });
  const models = createModelsModule({ db: isolated.db, identity: fixture.identity, access: async () => null, gateway: null,
    management: { secret: "capability-fixture-secret", directory: fixture.identity.directory,
      runtimeReference: () => null, runtimeScope: async () => null },
  });
  const workspaceId = crypto.randomUUID();
  const integration = createDshIntegration({ access: async () => ({ ...fixture.scope, workspaceSource: "cloud", workspaceId }), models: { current: models.current },
    skills: { current: async () => [] }, mcp: { current: async () => [] }, agents: { roster: async () => [] },
  });
  const response = await fixture.request(integration, "/api/v1/runtime/manifest");
  expect(response.status).toBe(200);
  const result = await response.json();
  for (const [index, record] of records.entries()) expect(result.models.find((row: { id: string }) => row.id === record.id)).toEqual({
    id: record.id, key: record.alias, name: record.name, number: 3, contextWindow: 65536, supportsImages: index === 0,
  });
});
