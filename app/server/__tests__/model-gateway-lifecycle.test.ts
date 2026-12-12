import { replaceGrants } from "@mothership/authorization/acl";
import { afterAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createModelsModule } from "@mothership/models";
import { gatewayAccount, gatewayAudit, gatewayCredential, gatewayModel } from "../../../packages/models/db/schema";
import { budgetPeriod, modelSecrets } from "../../../packages/models/src/services/gateway-utils";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : null;
afterAll(() => database?.client.end());
const config = { protocol: "openai" as const, baseURL: "https://provider.example/v1", model: "fixture", contextWindow: 4096,
  inputCostPerMillion: 2, outputCostPerMillion: 3, supportsTools: false, supportsImages: false };

/** Uses the real HTTP boundary while faults stay limited to this fixture's upstream management API. */
async function lifecycleFixture() {
  const fixture = await enterpriseFixture(database!.db);
  const controls = { failDeletion: false, failKeyUpdates: false, failDeleteIds: new Set<string>(), generatedKeys: 0, completions: 0, deletedRoutes: [] as string[],
    keyUpdates: [] as { models: string[]; blocked: boolean }[], ledgerModel: "fixture", lastCompletion: null as Record<string, unknown> | null,
    onCompletion: null as (() => Promise<void>) | null };
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url), path = url.pathname;
    if (path === "/v2/user/info") return Response.json({ user_id: url.searchParams.get("user_id"), spend: 0 });
    if (path === "/user/update") return Response.json({});
    if (path.endsWith("/update") && path.startsWith("/model/")) return new Response(null, { status: 404 });
    if (path === "/model/new") return Response.json({});
    if (path === "/model/delete") {
      const id = (await request.json()).id;
      controls.deletedRoutes.push(id);
      return Response.json({}, { status: controls.failDeletion || controls.failDeleteIds.has(id) ? 503 : 200 });
    }
    if (path === "/key/generate") { controls.generatedKeys++; return Response.json({ key: "sk-fixture-" + crypto.randomUUID() }); }
    if (path === "/key/delete") return Response.json({});
    if (path === "/key/update") { controls.keyUpdates.push(await request.json()); return Response.json({}, { status: controls.failKeyUpdates ? 503 : 200 }); }
    if (path === "/v1/chat/completions") {
      controls.completions++;
      controls.lastCompletion = await request.json();
      await controls.onCompletion?.();
      if (request.headers.get("authorization") === "Bearer fixture-master") return new Response(
        'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n' +
        'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n' + 'data: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
      return Response.json({ error: { message: "Max budget limit reached." } }, { status: 429 });
    }
    if (path === "/spend/logs/v2") return Response.json({ page: 1, page_size: 100, total: 1, total_is_capped: false,
      data: [{ request_id: "settled", user: "mothership:" + fixture.actor.userId, model: controls.ledgerModel,
        startTime: new Date(Date.now() - 1000).toISOString(), spend: 2.5, prompt_tokens: 20, completion_tokens: 5,
        metadata: { spend_logs_metadata: { mothershipOrganizationId: fixture.scope.organizationId } } }] });
    return new Response(null, { status: 404 });
  } });
  const models = createModelsModule({ db: database!.db, identity: fixture.identity, access: async () => fixture.scope,
    gateway: { baseURL: new URL("/v1/", proxy.url), key: "fixture-master", aliases: new Set() },
    management: { secret: "lifecycle-secret", directory: fixture.identity.directory, runtimeReference: () => "lifecycle-workspace",
      runtimeScope: async () => fixture.scope },
  });
  const app = createApp(fixture.identity.plugin, models.plugin);
  const call = (path: string, options: Parameters<typeof fixture.request>[2] = {}) =>
    fixture.request(app, "/api/model-gateway" + path, { cookie: fixture.cookie, ...options });
  const secret = modelSecrets("lifecycle-secret").seal("provider-credential");
  const [model] = await database!.db.insert(gatewayModel).values({ name: "Lifecycle model", alias: "lifecycle-" + crypto.randomUUID(),
    config, activeConfig: config, apiKey: secret, activeApiKey: secret, revision: 2, activeRevision: 2, enabled: true }).returning();
  await replaceGrants(database!.db, "model", model!.id, { organizationIds: null, userIds: [] });
  controls.ledgerModel = `mothership-model-${model!.id}-r2`;
  return { fixture, controls, models, model: model!, call, async stop() {
    await database!.db.update(gatewayModel).set({ enabled: false }).where(eq(gatewayModel.id, model!.id));
    const member = await fixture.identity.directory.member(fixture.scope);
    if (member) await database!.db.delete(gatewayCredential).where(eq(gatewayCredential.accountId, member.userId));
    proxy.stop(true);
  } };
}

test.skipIf(!database)("only administrators can test through the system identity without changing their zero or paused personal budget", async () => {
  const f = await lifecycleFixture();
  try {
    await database!.db.insert(gatewayAccount).values({ accountId: f.fixture.actor.userId, budget: "0", paused: true,
      periodStart: new Date(budgetPeriod().start) });
    expect((await f.call(`/models/${f.model.id}/test`, { body: {}, cookie: undefined })).status).toBe(401);
    expect((await f.call(`/models/${f.model.id}/test`, { body: {}, cookie: await f.fixture.signInMember() })).status).toBe(403);
    const result = await f.call(`/models/${f.model.id}/test`, { body: {} });
    expect(result.status).toBe(200);
    expect((await result.json()).data).toMatchObject({ ok: true });
    expect(f.controls.generatedKeys).toBe(0);
    expect(f.controls.completions).toBe(1);
    expect(f.controls.lastCompletion).toMatchObject({ metadata: { spend_logs_metadata: {
      mothershipPurpose: "model_connection_test", mothershipActorId: f.fixture.actor.userId, mothershipModelId: f.model.id, mothershipModelRevision: 2,
    } } });
    expect(f.controls.lastCompletion).not.toHaveProperty("user");
    const [personal] = await database!.db.select().from(gatewayAccount).where(eq(gatewayAccount.accountId, f.fixture.actor.userId));
    expect(personal).toMatchObject({ budget: "0.00000000", paused: true, spendBaseline: "0.00000000", resetCount: 0 });
    const audit = await database!.db.select().from(gatewayAudit).where(and(eq(gatewayAudit.actorId, f.fixture.actor.userId), eq(gatewayAudit.operation, "model.test")));
    expect(audit).toContainEqual(expect.objectContaining({ targetIds: [f.model.id], details: expect.objectContaining({ ok: true, revision: 2 }) }));
    expect(JSON.stringify(audit)).not.toContain("provider-credential");
    expect(JSON.stringify(audit)).not.toContain("fixture-master");
  } finally { await f.stop(); }
});

for (const action of ["edit", "delete"] as const) {
  test.skipIf(!database)(`a system probe remains audited when a concurrent ${action} prevents applying its result`, async () => {
    const f = await lifecycleFixture();
    try {
      f.controls.onCompletion = async () => {
        const changed = await f.call(`/models/${f.model.id}`, action === "edit"
          ? { method: "PATCH", body: { config: { ...config, model: "new-candidate" } } }
          : { method: "DELETE" });
        expect(changed.status).toBe(200);
      };
      const result = await f.call(`/models/${f.model.id}/test`, { body: {} });
      expect(result.status).toBe(action === "edit" ? 409 : 404);
      expect(f.controls.completions).toBe(1);
      const audit = await database!.db.select().from(gatewayAudit).where(and(eq(gatewayAudit.actorId, f.fixture.actor.userId), eq(gatewayAudit.operation, "model.test")));
      expect(audit).toEqual([expect.objectContaining({ targetIds: [f.model.id], details: expect.objectContaining({ ok: true, revision: 2 }) })]);
      const [saved] = await database!.db.select().from(gatewayModel).where(eq(gatewayModel.id, f.model.id));
      expect(saved!.testedRevision).toBeNull();
      expect(saved!.testResult).toBeNull();
      if (action === "edit") expect(saved!.revision).toBe(3);
      else expect(saved!.deletedAt).toBeInstanceOf(Date);
    } finally { await f.stop(); }
  });
}

test.skipIf(!database)("model deletion denies members, revokes runtime access and preserves historical model attribution", async () => {
  const f = await lifecycleFixture();
  try {
    const member = (await f.fixture.identity.directory.member(f.fixture.scope))!;
    await database!.db.insert(gatewayAccount).values({ accountId: member.userId, budget: "10", periodStart: new Date(budgetPeriod().start) });
    const key = (await f.models.runtime!(f.fixture.scope, new Request("http://localhost/runtime"))).key;
    const path = `/models/${f.model.id}`;
    expect((await f.call(path, { method: "DELETE", cookie: undefined })).status).toBe(401);
    expect((await f.call(path, { method: "DELETE", cookie: await f.fixture.signInMember() })).status).toBe(403);
    expect((await f.call(path, { method: "PATCH", body: { enabled: false } })).status).toBe(200);
    expect(await f.models.current(f.fixture.scope)).not.toContainEqual(expect.objectContaining({ resource: expect.objectContaining({ id: f.model.id }) }));
    expect((await f.call(path, { method: "DELETE" })).status).toBe(200);
    expect((await f.call(path, { method: "DELETE" })).status).toBe(200);
    expect(f.controls.deletedRoutes).toEqual(expect.arrayContaining([f.model.id + "-r1", f.model.id + "-r2"]));
    expect(f.controls.keyUpdates).toContainEqual(expect.objectContaining({ models: [], blocked: true }));
    expect(await f.models.visible(f.fixture.scope, f.model.id)).toBeNull();
    const response = await f.fixture.request(createApp(f.fixture.identity.plugin, f.models.plugin), `/api/v1/runtime/models/${f.model.id}/chat/completions`, {
      bearer: key, body: { model: f.model.alias, messages: [{ role: "user", content: "blocked" }] },
    });
    expect(response.status).toBe(403);
    const list = (await (await f.call("/models")).json()).data;
    expect(list.models.some((row: { id: string }) => row.id === f.model.id)).toBe(false);
    const report = (await (await f.call("/usage")).json()).data;
    expect(report.totals.spend).toBe(2.5);
    expect(report.models).toContainEqual(expect.objectContaining({ id: f.model.id, name: f.model.name, spend: 2.5 }));
    const [saved] = await database!.db.select().from(gatewayModel).where(eq(gatewayModel.id, f.model.id));
    expect(saved).toMatchObject({ enabled: false, apiKey: "", activeApiKey: null, deletionPending: false, deletedAt: expect.any(Date) });
    const recreated = await f.call("/models", { body: { name: "Recreated", alias: f.model.alias, config, apiKey: "new-key", organizationIds: null } });
    expect(recreated.status).toBe(201);
    expect((await recreated.json()).data.id).not.toBe(f.model.id);
    expect(await f.models.visible(f.fixture.scope, f.model.id)).toBeNull();
    expect((await f.call(`/models/${f.model.id}/enable`, { body: {} })).status).toBe(404);
    expect((await f.call(path, { method: "PATCH", body: { name: "resurrect" } })).status).toBe(404);
  } finally { await f.stop(); }
});

test.skipIf(!database)("a deleted model stays unavailable while failed native route cleanup is retried by reconciliation", async () => {
  const f = await lifecycleFixture();
  try {
    f.controls.failDeletion = true;
    expect((await f.call(`/models/${f.model.id}`, { method: "DELETE" })).status).toBe(503);
    const [pending] = await database!.db.select().from(gatewayModel).where(eq(gatewayModel.id, f.model.id));
    expect(pending).toMatchObject({ enabled: false, apiKey: "", activeApiKey: null, deletionPending: true });
    expect(await f.models.visible(f.fixture.scope, f.model.id)).toBeNull();
    f.controls.failDeletion = false;
    await f.models.reconcile();
    const [finished] = await database!.db.select().from(gatewayModel).where(eq(gatewayModel.id, f.model.id));
    expect(finished).toMatchObject({ deletionPending: false, lastError: null });
  } finally { await f.stop(); }
});

test.skipIf(!database)("deletion also removes a candidate whose native activation was saved before its acknowledgement was lost", async () => {
  const f = await lifecycleFixture();
  try {
    await database!.db.update(gatewayModel).set({ revision: 3 }).where(eq(gatewayModel.id, f.model.id));
    expect((await f.call(`/models/${f.model.id}`, { method: "DELETE" })).status).toBe(200);
    expect(f.controls.deletedRoutes).toContain(f.model.id + "-r3");
  } finally { await f.stop(); }
});

test.skipIf(!database)("one failed credential update or deletion does not starve independent model cleanup", async () => {
  const f = await lifecycleFixture();
  try {
    const member = (await f.fixture.identity.directory.member(f.fixture.scope))!;
    await database!.db.insert(gatewayAccount).values({ accountId: member.userId, budget: "10", periodStart: new Date(budgetPeriod().start) });
    await f.models.runtime!(f.fixture.scope, new Request("http://localhost/runtime"));
    const [other] = await database!.db.insert(gatewayModel).values({ name: "Other pending deletion", alias: "other-" + crypto.randomUUID(),
      config, apiKey: "unused", activeRevision: 1 }).returning();
    f.controls.failDeletion = true;
    f.controls.failKeyUpdates = true;
    expect((await f.call(`/models/${f.model.id}`, { method: "DELETE" })).status).toBe(503);
    expect((await f.call(`/models/${other!.id}`, { method: "DELETE" })).status).toBe(503);
    f.controls.failDeletion = false;
    f.controls.failDeleteIds.add(f.model.id + "-r1");
    f.controls.failKeyUpdates = true;
    await expect(f.models.reconcile()).rejects.toMatchObject({ status: 503 });
    const [independent] = await database!.db.select().from(gatewayModel).where(eq(gatewayModel.id, other!.id));
    expect(independent).toMatchObject({ deletionPending: false, lastError: null });
    f.controls.failDeleteIds.clear();
    await expect(f.models.reconcile()).rejects.toMatchObject({ status: 503 });
    const [withoutKeySync] = await database!.db.select().from(gatewayModel).where(eq(gatewayModel.id, f.model.id));
    expect(withoutKeySync).toMatchObject({ deletionPending: false });
    f.controls.failKeyUpdates = false;
    await f.models.reconcile();
  } finally { await f.stop(); }
});

test.skipIf(!database)("alias-only historical rows follow the model lifetime when a deleted alias is reused", async () => {
  const f = await lifecycleFixture();
  try {
    await database!.db.update(gatewayModel).set({ enabled: false, createdAt: new Date(Date.now() - 10000),
      deletedAt: new Date(Date.now() - 5000) }).where(eq(gatewayModel.id, f.model.id));
    const [reused] = await database!.db.insert(gatewayModel).values({ name: "Reused alias", alias: f.model.alias, config,
      apiKey: "unused", createdAt: new Date(Date.now() - 2000) }).returning();
    f.controls.ledgerModel = f.model.alias;
    const report = (await (await f.call("/usage")).json()).data;
    expect(report.models).toEqual([expect.objectContaining({ id: reused!.id, name: reused!.name, spend: 2.5 })]);
  } finally { await f.stop(); }
});
