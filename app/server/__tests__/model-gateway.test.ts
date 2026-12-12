import { syncAuthorization } from "@mothership/authorization";
import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import type { GatewayModel, QuotaAccount } from "@mothership/models/contracts";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { gatewayModel } from "../../../packages/models/db/schema";
import { eq } from "drizzle-orm";

const databaseURL = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = databaseURL ? openDatabase(databaseURL) : null;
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
  expect((await response.json()).data).toMatchObject({ configured: true });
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
  expect(created.status).toBe(201);
  const text = await created.text();
  expect(text).not.toContain(input.apiKey);
  const record = JSON.parse(text).data;
  expect(record).toMatchObject({ name: input.name, alias: input.alias, hasApiKey: true, enabled: false, testStatus: "untested" });
  const [stored] = await database.db.select().from(gatewayModel).where(eq(gatewayModel.id, record.id));
  expect(stored!.apiKey).not.toContain(input.apiKey);
  expect(stored!.activeConfig).toBeNull();
  expect((await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie, body: input })).status).toBe(409);
  expect((await fixture.request(app, `/api/model-gateway/models/${record.id}/enable`, { cookie: fixture.cookie, body: {} })).status).toBe(409);
});

test.skipIf(!database)("enabled models with no grants reject valid workspace credentials until authorized", async () => {
  if (!database || !databaseURL) return;
  await using isolated = await temporaryDatabase(databaseURL, database.client);
  const fixture = await enterpriseFixture(isolated.db);
  const workspace = "model-test-workspace-" + crypto.randomUUID();
  const alias = "ungranted-" + crypto.randomUUID();
  const completions: string[] = [];
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/v2/user/info") return Response.json({ user_id: url.searchParams.get("user_id"), spend: 0 });
    if (url.pathname === "/spend/logs/v2") return Response.json({ data: [], page: 1, page_size: 100, total: 0, total_is_capped: false });
    if (url.pathname === "/key/generate") return Response.json({ key: "sk-fixture-" + crypto.randomUUID() });
    if (url.pathname === "/v1/chat/completions") {
      const body = await request.json() as { model: string; stream?: boolean };
      completions.push(body.model);
      if (body.stream) return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n' +
        'data: {"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: [DONE]\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      });
      return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
    }
    if (["/model/new", "/model/delete", "/key/delete", "/user/update", "/key/update"].includes(url.pathname)) return Response.json({});
    return new Response(null, { status: 404 });
  } });
  try {
    const models = createModelsModule({ db: isolated.db, identity: fixture.identity, access: async () => null,
      gateway: { baseURL: new URL("/v1/", proxy.url), key: "sk-test-management", aliases: new Set() },
      management: { secret: "test-configuration-encryption-secret", directory: fixture.identity.directory,
        runtimeReference: (request) => request.headers.get("X-Test-Workspace"),
        runtimeScope: async (reference) => reference === workspace ? fixture.scope : null },
    });
    const app = createApp(fixture.identity.plugin, models.plugin);
    const cookie = fixture.cookie;
    const create = await fixture.request(app, "/api/model-gateway/models", { cookie, body: {
      name: "Ungranted", alias, config: { ...configuration, supportsTools: false }, apiKey: "provider-secret",
    } });
    expect(create.status).toBe(201);
    const record = (await create.json()).data as GatewayModel;
    expect(record.organizationIds).toEqual([]);
    const path = `/api/model-gateway/models/${record.id}`;
    const tested = await fixture.request(app, path + "/test", { cookie, body: {} });
    expect(tested.status).toBe(200);
    expect((await tested.json()).data).toMatchObject({ ok: true });
    const enabled = await fixture.request(app, path + "/enable", { cookie, body: {} });
    expect(enabled.status).toBe(200);
    expect((await enabled.json()).data).toMatchObject({ organizationIds: [], enabled: true, activeRevision: record.revision, testStatus: "verified" });

    const mine = await fixture.request(app, "/api/model-gateway/mine", { cookie: await fixture.signInMember() });
    expect(mine.status).toBe(200);
    const { quota } = (await mine.json()).data as { quota: QuotaAccount };
    expect((await fixture.request(app, "/api/model-gateway/quotas/batch", { cookie, method: "PATCH", body: { ids: [quota.id], budget: 10 } })).status).toBe(200);
    const { key } = await models.runtime!(fixture.scope, new Request("http://localhost/runtime", { headers: { "X-Test-Workspace": workspace } }));
    const complete = () => fixture.request(app, `/api/v1/runtime/models/${record.id}/chat/completions`, { bearer: key,
      body: { model: record.alias, messages: [{ role: "user", content: "OK" }] } });
    const patch = (suffix: string, body: unknown) => fixture.request(app, path + suffix, { cookie, method: "PATCH", body });
    const denied = async (callCount: number) => {
      const result = await complete();
      expect(result.status).toBe(403);
      expect(await result.json()).toMatchObject({ error: {
        code: "mothership_model_unavailable", message: expect.stringContaining("当前账号未获授权"),
      } });
      expect(completions).toHaveLength(callCount);
    };
    const before = completions.length;
    await denied(before);
    for (const endpoint of ["", "/organizations"]) {
      expect((await patch(endpoint, { organizationIds: null })).status).toBe(422);
    }
    expect((await patch("/organizations", { organizationIds: [fixture.scope.organizationId], grantRevision: record.grantRevision })).status).toBe(200);
    expect((await patch("", { organizationIds: null, grantRevision: record.grantRevision })).status).toBe(409);
    const direct = await patch("/organizations", { organizationIds: [], userIds: [quota.accountId], grantRevision: record.grantRevision + 1 });
    expect(direct.status).toBe(200);
    expect((await direct.json()).data).toMatchObject({ organizationIds: [], userIds: [quota.accountId] });
    expect((await patch("/organizations", { organizationIds: [], userIds: [], grantRevision: record.grantRevision + 1 })).status).toBe(409);
    expect((await models.current(fixture.scope)).some(item => item.resource.id === record.id)).toBe(true);
    const granted = await complete();
    expect(granted.status).toBe(200);
    expect(await granted.text()).toContain("OK");
    expect(completions).toHaveLength(before + 1);
    const cleared = await patch("/organizations", { organizationIds: [], userIds: [], grantRevision: record.grantRevision + 2 });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).data).toMatchObject({ organizationIds: [], enabled: true, activeRevision: record.revision,
      revision: record.revision, testStatus: "verified" });
    await denied(before + 1);

    for (const endpoint of ["", "/organizations"]) {
      for (const stale of [{ name: "Stale name" }, { config: configuration }, { apiKey: "" }, { enabled: false }]) {
        expect((await patch(endpoint, { ...stale, organizationIds: null })).status).toBe(422);
      }
      await denied(before + 1);
    }
    const renamed = await patch("", { name: "Configuration only" });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).data).toMatchObject({ name: "Configuration only", organizationIds: [], enabled: true, testStatus: "verified" });
    await denied(before + 1);

    const config = Bun.YAML.parse(await Bun.file(new URL("../../../packages/authorization/config/roles.yaml", import.meta.url)).text()) as { roles: unknown[] };
    config.roles.push({ key: "operator", name: "Operator", scope: "platform", permissions: [
      { key: "model.grant", scope: "all" }, { key: "model.enable", scope: "all" },
    ] });
    for (const action of ["budget.read", "usage.read"]) config.roles.push({
      key: action.split(".")[0], scope: "platform", name: action, permissions: [{ key: action, scope: "all" }],
    });
    await syncAuthorization(isolated.db, config);
    expect((await fixture.request(app, "/api/users/" + quota.accountId, {
      cookie, method: "PATCH", body: { role: "operator" },
    })).status).toBe(200);
    const operator = await fixture.signInMember();
    const change = (body: unknown) => fixture.request(app, path, { cookie: operator, method: "PATCH", body });
    expect((await change({ name: "Forbidden", enabled: false })).status).toBe(403);
    expect((await (await change({ enabled: false })).json()).data).toEqual({
      id: record.id, revision: record.revision, grantRevision: record.grantRevision + 3,
    });
    expect((await (await change({ organizationIds: null, grantRevision: record.grantRevision + 3 })).json()).data).toEqual({
      id: record.id, revision: record.revision, grantRevision: record.grantRevision + 4,
    });
    for (const [role, route] of [["budget", "quotas"], ["usage", "usage"]]) {
      expect((await fixture.request(app, "/api/users/" + quota.accountId, {
        cookie, method: "PATCH", body: { role },
      })).status).toBe(200);
      expect((await fixture.request(app, "/api/model-gateway/" + route, { cookie: operator })).status).toBe(200);
      expect((await change({ enabled: false })).status).toBe(403);
    }
  } finally { proxy.stop(true); }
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
    const report = (await response.json()).data;
    const totals = { spend: 2, inputTokens: 3, outputTokens: 4, requests: 2, pending: 1 };
    expect(report.totals).toEqual(totals);
    for (const grouping of [report.organizations, report.models, report.accounts]) expect(grouping).toEqual([expect.objectContaining(totals)]);
  } finally { proxy.stop(true); }
});
