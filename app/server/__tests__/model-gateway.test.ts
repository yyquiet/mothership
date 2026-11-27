import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { gatewayModel } from "../../../packages/models/db/schema";
import { eq } from "drizzle-orm";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : null;
afterAll(() => database?.client.end());

test.skipIf(!database)("system model management requires a platform administrator without selecting an organization", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db);
  const models = createModelsModule({ db: database.db, identity: fixture.identity, access: async () => null,
    gateway: { baseURL: new URL("http://127.0.0.1:1/v1/"), key: "sk-test-management", aliases: new Set() },
    management: { secret: "test-configuration-encryption-secret", directory: fixture.identity.directory,
      runtimeReference: () => null, runtimeScope: async () => null },
  });
  const app = createApp(fixture.identity.plugin, models.plugin);
  expect((await fixture.request(app, "/api/model-gateway/models")).status).toBe(401);
  expect((await fixture.request(app, "/api/model-gateway/models", { cookie: await fixture.signInMember() })).status).toBe(403);
  const response = await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ configured: true });
});

const configuration = { protocol: "openai", baseURL: "https://provider.example.test/v1", model: "real-chat", contextWindow: 128000,
  inputCostPerMillion: 1, outputCostPerMillion: 3, supportsTools: true, supportsImages: false };

test.skipIf(!database)("system model creation encrypts write-only credentials and validates organization grants", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db);
  const models = createModelsModule({ db: database.db, identity: fixture.identity, access: async () => null,
    gateway: { baseURL: new URL("http://127.0.0.1:1/v1/"), key: "sk-test-management", aliases: new Set() },
    management: { secret: "test-configuration-encryption-secret", directory: fixture.identity.directory,
      runtimeReference: () => null, runtimeScope: async () => null },
  });
  const app = createApp(fixture.identity.plugin, models.plugin);
  const input = { name: "Real provider", alias: "real-" + crypto.randomUUID(), config: configuration,
    apiKey: "provider-secret-must-never-be-returned", organizationIds: null };
  expect((await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie,
    body: { ...input, organizationIds: [crypto.randomUUID()] } })).status).toBe(422);
  const created = await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie, body: input });
  expect(created.status).toBe(200);
  const text = await created.text();
  expect(text).not.toContain(input.apiKey);
  const record = JSON.parse(text);
  expect(record).toMatchObject({ name: input.name, alias: input.alias, hasApiKey: true, enabled: false, testStatus: "untested" });
  const [stored] = await database.db.select().from(gatewayModel).where(eq(gatewayModel.id, record.id));
  expect(stored!.apiKey).not.toContain(input.apiKey);
  expect(stored!.activeConfig).toBeNull();
  expect((await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie, body: input })).status).toBe(409);
  expect((await fixture.request(app, `/api/model-gateway/models/${record.id}/enable`, { cookie: fixture.cookie, body: {} })).status).toBe(409);
});

test.skipIf(!database)("a model defaults to no authorization and explicit removal preserves the active tested revision", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db);
  const models = createModelsModule({ db: database.db, identity: fixture.identity, access: async () => null,
    gateway: null, management: { secret: "test-configuration-encryption-secret", directory: fixture.identity.directory,
      runtimeReference: () => null, runtimeScope: async () => null } });
  const app = createApp(fixture.identity.plugin, models.plugin);
  const cookie = fixture.cookie;
  const created = await fixture.request(app, "/api/model-gateway/models", { cookie, body: {
    name: "Ungranted", alias: "ungranted-" + crypto.randomUUID(), config: configuration, apiKey: "provider-secret",
  } });
  expect(created.status).toBe(200);
  const record = await created.json() as { id: string; organizationIds: string[] };
  expect(record.organizationIds).toEqual([]);
  const [row] = await database.db.select().from(gatewayModel).where(eq(gatewayModel.id, record.id));
  await database.db.update(gatewayModel).set({ enabled: true, activeConfig: row!.config, activeRevision: row!.revision, testedRevision: row!.revision })
    .where(eq(gatewayModel.id, record.id));
  expect(await models.visible(fixture.scope, record.id)).toBeNull();
  const cleared = await fixture.request(app, `/api/model-gateway/models/${record.id}/organizations`, { cookie, method: "PATCH", body: { organizationIds: [] } });
  expect(cleared.status).toBe(200);
  const [updated] = await database.db.select().from(gatewayModel).where(eq(gatewayModel.id, record.id));
  expect(updated).toMatchObject({ organizationIds: [], enabled: true, activeRevision: row!.revision, testedRevision: row!.revision });
});

test.skipIf(!database)("aggregate reporting validates dates and forbids personal query impersonation before contacting LiteLLM", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db);
  const models = createModelsModule({ db: database.db, identity: fixture.identity, access: async () => null,
    gateway: { baseURL: new URL("http://127.0.0.1:1/v1/"), key: "sk-test-management", aliases: new Set() },
    management: { secret: "test-configuration-encryption-secret", directory: fixture.identity.directory,
      runtimeReference: () => null, runtimeScope: async () => null },
  });
  const app = createApp(fixture.identity.plugin, models.plugin);
  const memberCookie = await fixture.signInMember();
  expect((await fixture.request(app, "/api/model-gateway/usage?period=custom&from=2026-11-20&to=2026-11-01", { cookie: fixture.cookie })).status).toBe(400);
  expect((await fixture.request(app, "/api/model-gateway/usage?period=custom&from=2026-02-30&to=2026-03-01", { cookie: fixture.cookie })).status).toBe(400);
  expect((await fixture.request(app, "/api/model-gateway/usage", { cookie: memberCookie })).status).toBe(403);
  expect((await fixture.request(app, "/api/model-gateway/mine?accountId=" + fixture.actor.userId, { cookie: memberCookie })).status).toBe(400);
});

test.skipIf(!database)("aggregate reports keep incomplete settlement out of fees and token totals", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db);
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    const row = { model: "fixture", user: "mothership:" + fixture.actor.userId, startTime: new Date(Date.now() - 1000).toISOString(),
      metadata: { spend_logs_metadata: { mothershipOrganizationId: fixture.scope.organizationId } } };
    return Response.json({ data: [
      { ...row, request_id: "settled", spend: 2, prompt_tokens: 3, completion_tokens: 4 },
      { ...row, request_id: "pending", spend: null, prompt_tokens: 123, completion_tokens: 5 },
    ], page: 1, page_size: 100, total: 2, total_is_capped: false });
  } });
  try {
    const models = createModelsModule({ db: database.db, identity: fixture.identity, access: async () => null,
      gateway: { baseURL: new URL("/v1/", proxy.url), key: "sk-fixture", aliases: new Set() },
      management: { secret: "settlement-fixture-secret", directory: fixture.identity.directory,
        runtimeReference: () => null, runtimeScope: async () => null },
    });
    const response = await fixture.request(createApp(fixture.identity.plugin, models.plugin), "/api/model-gateway/usage", { cookie: fixture.cookie });
    expect(response.status).toBe(200);
    const report = await response.json();
    const totals = { spend: 2, inputTokens: 3, outputTokens: 4, requests: 2, pending: 1 };
    expect(report.totals).toEqual(totals);
    for (const grouping of [report.organizations, report.models, report.accounts]) expect(grouping).toEqual([expect.objectContaining(totals)]);
  } finally { proxy.stop(true); }
});
