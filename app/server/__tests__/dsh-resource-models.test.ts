import { replaceGrants } from "@mothership/authorization/acl";
import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import { readApiData } from "@mothership/api/client";
import { createApp } from "../app";
import { eq } from "drizzle-orm";
import { gatewayModel, gatewaySettings } from "../../../packages/models/db/schema";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : null;
afterAll(() => database?.client.end());

test.skipIf(!database)("workspace models expose serving capabilities, retain zero-budget grants, and exclude private provider settings", async () => {
  if (!database || !url) return;
  await using isolated = await temporaryDatabase(url, database.client);
  const fixture = await enterpriseFixture(isolated.db);
  const serving = { protocol: "openai" as const, baseURL: "https://private.provider.test/v1", model: "provider-model",
    contextWindow: 128000, supportsImages: false, supportsTools: true, inputCostPerMillion: 2, outputCostPerMillion: 8 };
  const draft = { ...serving, contextWindow: 64000, inputCostPerMillion: 100 };
  const [active, other, disabled] = await isolated.db.insert(gatewayModel).values([
    { name: "Available", alias: "available", config: draft, apiKey: "candidate-private", activeConfig: serving, activeApiKey: "serving-private",
      enabled: true, activeRevision: 2 },
    { name: "Other organization", alias: "other", config: serving, apiKey: "private", activeConfig: serving, enabled: true },
    { name: "Disabled", alias: "disabled", config: serving, apiKey: "private", activeConfig: serving, enabled: false },
  ]).returning();
  await replaceGrants(isolated.db, "model", active!.id, { organizationIds: [fixture.scope.organizationId], userIds: [] });
  await replaceGrants(isolated.db, "model", other!.id, { organizationIds: [crypto.randomUUID()], userIds: [] });
  await replaceGrants(isolated.db, "model", disabled!.id, { organizationIds: null, userIds: [] });
  const models = createModelsModule({ db: isolated.db, identity: fixture.identity, access: async () => null, gateway: null,
    management: { secret: "dsh-resource-test-secret", directory: fixture.identity.directory, runtimeReference: () => null, runtimeScope: async () => null } });
  const catalog = await models.workspaceCatalog(fixture.scope);
  const versionId = catalog[0]?.versionId;
  expect(versionId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  expect(versionId).not.toBe(active!.id);
  expect(catalog).toEqual([{ id: active!.id, versionId, revision: 2, name: "Available", alias: "available", contextWindow: 128000,
    supportsTools: true, supportsImages: false, inputCostPerMillion: 2, outputCostPerMillion: 8 }]);
  expect(await models.workspaceCatalog(fixture.scope)).toEqual(catalog);
  expect((await models.current(fixture.scope))[0]?.version.id).toBe(active!.id);
  await isolated.db.update(gatewayModel).set({ activeConfig: draft, activeRevision: 3 }).where(eq(gatewayModel.id, active!.id));
  const [successor] = await models.workspaceCatalog(fixture.scope);
  expect(successor).toMatchObject({ id: active!.id, revision: 3, contextWindow: 64000, inputCostPerMillion: 100 });
  expect(successor?.versionId).not.toBe(versionId);
  expect(JSON.stringify(catalog)).not.toContain("private");
  expect(JSON.stringify(catalog)).not.toContain("baseURL");
  expect(await models.workspaceCatalog({ ...fixture.scope, memberId: crypto.randomUUID() })).toEqual([]);
  const member = await fixture.identity.directory.member(fixture.scope);
  const actor = { userId: member!.userId, email: "member@example.test", platformAdmin: false };
  const unavailable = await models.personalUsage(actor);
  expect(unavailable.quota).toBeNull();
  expect(unavailable.report).toBeNull();
  expect(unavailable.errors.quota).toBeTruthy();
  expect(unavailable.errors.report).toBeTruthy();
  expect((await models.workspaceCatalog(fixture.scope)).length).toBe(1);
});

test.skipIf(!database)("organization model lists and pinned IDs only resolve authorized gateway records", async () => {
  if (!database || !url) return;
  await using isolated = await temporaryDatabase(url, database.client);
  const { identity, scope, cookie, signInMember, request } = await enterpriseFixture(isolated.db);
  const config = { protocol: "openai" as const, baseURL: "https://provider.test/v1", model: "private",
    contextWindow: 8192, supportsImages: false, supportsTools: true, inputCostPerMillion: 1, outputCostPerMillion: 2 };
  const [model] = await isolated.db.insert(gatewayModel).values({
    name: "Managed", alias: "managed", config, activeConfig: config, apiKey: "private", enabled: true,
  }).returning();
  const id = model!.id;
  const models = createModelsModule({ db: isolated.db, identity, access: async () => null, gateway: null,
    management: { secret: "dsh-resource-test-secret", directory: identity.directory, runtimeReference: () => null, runtimeScope: async () => null } });
  const app = createApp(identity.plugin, models.plugin);
  const org = "/api/organizations/" + scope.organizationId;
  const list = (session: string) => request(app, org + "/models", { cookie: session });
  expect((await list(await signInMember())).status).toBe(403);
  expect(await readApiData(await list(cookie))).toEqual([]);
  await replaceGrants(isolated.db, "model", id, { organizationIds: [scope.organizationId], userIds: [] });
  expect(await readApiData(await list(cookie))).toMatchObject([{ id, versions: [{ id }] }]);
  expect((await models.published(scope.organizationId, id))?.version.id).toBe(id);
  expect((await models.visible(scope, id))?.resource.id).toBe(id);
  const unknown = crypto.randomUUID();
  expect(await models.visible(scope, unknown)).toBeNull();
  expect(await models.published(scope.organizationId, unknown)).toBeNull();
  await replaceGrants(isolated.db, "model", id, { organizationIds: [], userIds: [] });
  expect(await models.visible(scope, id)).toBeNull();
  expect(await models.published(scope.organizationId, id)).toBeNull();
  expect(await readApiData(await list(cookie))).toEqual([]);
  expect((await request(app, org, { cookie, method: "PATCH", body: { active: false } })).status).toBe(200);
  expect((await list(cookie)).status).toBe(409);
});

test.skipIf(!database)("an unavailable spend log preserves the actual shared allowance from user accounting", async () => {
  if (!database || !url) return;
  await using isolated = await temporaryDatabase(url, database.client);
  const fixture = await enterpriseFixture(isolated.db);
  const member = (await fixture.identity.directory.member(fixture.scope))!;
  await isolated.db.insert(gatewaySettings).values({ key: "default", defaultBudget: "200" });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    const userId = "mothership:" + member.userId;
    if (pathname === "/v2/user/info" && searchParams.get("user_id") === userId) return Response.json({ user_id: userId, spend: 10 });
    if (pathname === "/user/update") return Response.json({});
    if (pathname === "/spend/logs/v2") return new Response("private upstream usage failure", { status: 503 });
    return new Response(null, { status: 404 });
  } });
  try {
    const models = createModelsModule({ db: isolated.db, identity: fixture.identity, access: async () => null,
      gateway: { baseURL: new URL("/v1/", upstream.url), key: "fixture-only" },
      management: { secret: "dsh-resource-test-secret", directory: fixture.identity.directory, runtimeReference: () => null, runtimeScope: async () => null } });
    const result = await models.personalUsage({ userId: member.userId, email: "member@example.test", platformAdmin: false });
    expect(result.quota).toMatchObject({ budget: 200, used: 10, remaining: 190 });
    expect(result.quota).not.toHaveProperty("spent");
    expect(result.report).toBeNull();
    expect(result.errors.report).toBeTruthy();
    expect(result.errors.quota).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("private upstream");
  } finally { await upstream.stop(true); }
});
