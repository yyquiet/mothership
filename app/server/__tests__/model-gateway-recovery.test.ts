import { replaceGrants } from "@mothership/authorization/acl";
import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import { gatewayAccount, gatewayCredential, gatewayModel } from "../../../packages/models/db/schema";
import { eq } from "drizzle-orm";
import { budgetPeriod } from "../../../packages/models/src/services/gateway-utils";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : null;
afterAll(() => database?.client.end());

test.skipIf(!database)("an uncertain key update is retried even after the desired scope returns to its old value", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db), member = (await fixture.identity.directory.member(fixture.scope))!;
  const other = await (await fixture.request(fixture.identity.plugin, "/api/organizations", { cookie: fixture.cookie,
    body: { name: "Other model recovery organization" } })).json() as { id: string };
  await database.db.insert(gatewayAccount).values({ accountId: member.userId, budget: "10", periodStart: new Date(budgetPeriod().start) });
  const config = { protocol: "openai" as const, baseURL: "https://provider.test/v1", model: "recovery", contextWindow: 4096,
    inputCostPerMillion: 1, outputCostPerMillion: 2, supportsTools: false, supportsImages: false };
  const [model] = await database.db.insert(gatewayModel).values({ name: "Recovery model", alias: "recovery-" + crypto.randomUUID(),
    config, activeConfig: config, apiKey: "not-used-in-this-test", enabled: true, activeRevision: 1 }).returning();
  await replaceGrants(database!.db, "model", model!.id, { organizationIds: null, userIds: [] });
  let failUpdates = false, keyUpdates = 0;
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v2/user/info") return Response.json({ user_id: "mothership:" + member.userId, spend: 0 });
    if (path === "/user/update") return Response.json({ user_id: "mothership:" + member.userId });
    if (path === "/key/generate") return Response.json({ key: "sk-recovery-" + crypto.randomUUID() });
    if (path === "/key/update") { keyUpdates++; return Response.json({}, { status: failUpdates ? 503 : 200 }); }
    if (path === "/key/delete") return Response.json({ deleted_keys: [] });
    if (path === "/spend/logs/v2") return Response.json({ data: [], page: 1, page_size: 100, total: 0, total_is_capped: false });
    return new Response(null, { status: 404 });
  } });
  try {
    const models = createModelsModule({ db: database.db, identity: fixture.identity,
      access: async () => fixture.scope, gateway: { baseURL: new URL("/v1/", proxy.url), key: "sk-test-management", aliases: new Set() },
      management: { secret: "recovery-test-secret", directory: fixture.identity.directory, runtimeReference: () => "recovery-workspace",
        runtimeScope: async ref => ref === "recovery-workspace" ? fixture.scope : null },
    });
    const app = createApp(fixture.identity.plugin, models.plugin);
    await models.runtime!(fixture.scope, new Request("http://localhost/runtime"));
    failUpdates = true;
    expect((await fixture.request(app, `/api/model-gateway/models/${model!.id}`, { method: "PATCH", cookie: fixture.cookie,
      body: { organizationIds: [other.id], grantRevision: model!.grantRevision } })).status).toBe(503);
    failUpdates = false;
    const recovered = await fixture.request(app, `/api/model-gateway/models/${model!.id}`, { method: "PATCH", cookie: fixture.cookie,
      body: { organizationIds: null, grantRevision: model!.grantRevision + 1 } });
    expect(recovered.status).toBe(200);
    expect(keyUpdates).toBe(2);
    expect((await recovered.json()).data).toMatchObject({ lastError: null, organizationIds: null });
    const [quota] = await database.db.select().from(gatewayAccount).where(eq(gatewayAccount.accountId, member.userId));
    const change = (paused: boolean) => fixture.request(app, "/api/model-gateway/quotas/batch", { method: "PATCH", cookie: fixture.cookie,
      body: { ids: [quota!.id], paused } });
    expect((await change(true)).status).toBe(200);
    failUpdates = true;
    expect((await change(false)).status).toBe(503);
    const failedRead = await fixture.request(app, "/api/model-gateway/mine", { cookie: await fixture.signInMember() });
    expect(failedRead.status).toBe(200);
    expect((await failedRead.json()).data).toMatchObject({ quota: { syncError: expect.any(String), paused: false } });
    failUpdates = false;
    expect((await change(false)).status).toBe(200);
    const repairedRead = await fixture.request(app, "/api/model-gateway/mine", { cookie: await fixture.signInMember() });
    expect((await repairedRead.json()).data).toMatchObject({ quota: { syncError: null, paused: false } });
  } finally {
    await database.db.update(gatewayModel).set({ enabled: false }).where(eq(gatewayModel.id, model!.id));
    await database.db.delete(gatewayCredential).where(eq(gatewayCredential.accountId, member.userId));
    proxy.stop(true);
  }
});

test.skipIf(!database)("a regressed native spend counter cannot silently grant an extra allowance", async () => {
  if (!database) return;
  const fixture = await enterpriseFixture(database.db), member = (await fixture.identity.directory.member(fixture.scope))!;
  await database.db.insert(gatewayAccount).values({ accountId: member.userId, budget: "10", spendBaseline: "5", periodStart: new Date(budgetPeriod().start) });
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v2/user/info") return Response.json({ user_id: "mothership:" + member.userId, spend: 1 });
    if (path === "/user/update") return Response.json({ user_id: "mothership:" + member.userId });
    if (path === "/key/generate") return Response.json({ key: "sk-counter-regression" });
    return new Response(null, { status: 404 });
  } });
  try {
    const models = createModelsModule({ db: database.db, identity: fixture.identity, access: async () => fixture.scope,
      gateway: { baseURL: new URL("/v1/", proxy.url), key: "sk-test-management", aliases: new Set() },
      management: { secret: "counter-regression-secret", directory: fixture.identity.directory,
        runtimeReference: () => "regressed-workspace", runtimeScope: async () => fixture.scope },
    });
    await expect(models.runtime!(fixture.scope, new Request("http://localhost/runtime"))).rejects.toMatchObject({ status: 503 });
  } finally {
    await database.db.delete(gatewayCredential).where(eq(gatewayCredential.accountId, member.userId));
    await database.db.delete(gatewayAccount).where(eq(gatewayAccount.accountId, member.userId));
    proxy.stop(true);
  }
});
