import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import { createLiteLlmClient } from "../../../packages/models/src/adapters/gateway";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { gatewayAccount } from "../../../packages/models/db/schema";
import { eq } from "drizzle-orm";

const databaseURL = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const gatewayURL = process.env.MOTHERSHIP_TEST_LITELLM_URL;
const gatewayKey = process.env.MOTHERSHIP_TEST_LITELLM_KEY;
const database = databaseURL ? openDatabase(databaseURL) : null;
afterAll(() => database?.client.end());

async function settled(check: () => Promise<boolean>) {
  const deadline = Date.now() + 35_000;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error("LiteLLM asynchronous spend did not settle");
    await Bun.sleep(300);
  }
}

test.skipIf(!database || !gatewayURL || !gatewayKey)("real LiteLLM keys share account quotas, preserve reset history and enforce live organization scope", async () => {
  if (!database || !gatewayURL || !gatewayKey) return;
  const fixture = await enterpriseFixture(database.db);
  const memberIdentity = (await fixture.identity.directory.member(fixture.scope))!;
  const member = (await fixture.identity.directory.account(memberIdentity.userId))!;
  const memberCookie = await fixture.signInMember();
  const secondOrg = await (await fixture.request(fixture.identity.plugin, "/api/organizations", {
    cookie: fixture.cookie, body: { name: "Second gateway organization" },
  })).json() as { id: string };
  const invitation = await (await fixture.request(fixture.identity.plugin, `/api/organizations/${secondOrg.id}/invitations`, {
    cookie: fixture.cookie, body: { email: member.email, role: "member" },
  })).json() as { token: string };
  const secondMember = await (await fixture.request(fixture.identity.plugin, "/api/invitations/accept", {
    cookie: memberCookie, body: { token: invitation.token },
  })).json() as { id: string };
  expect(secondMember.id).toBeDefined();
  const scopeTwo = { organizationId: secondOrg.id, memberId: secondMember.id };
  const scopes = new Map([["workspace-one", fixture.scope], ["workspace-two", scopeTwo]]);
  const access = async (request: Request) => scopes.get(request.headers.get("Authorization")?.replace("Bearer ", "") ?? "") ?? null;
  const connection = { baseURL: new URL(gatewayURL), key: gatewayKey, aliases: new Set<string>() };
  const native = createLiteLlmClient(connection);
  const models = createModelsModule({ db: database.db, identity: fixture.identity, access, gateway: connection,
    management: { secret: "gateway-live-test-configuration-secret", directory: fixture.identity.directory,
      runtimeReference: request => request.headers.get("Authorization")?.replace("Bearer ", "") ?? null,
      runtimeScope: async reference => scopes.get(reference) ?? null },
  });
  const app = createApp(fixture.identity.plugin, models.plugin);
  let providerCalls = 0;
  const provider = Bun.serve({ hostname: "0.0.0.0", port: 0, async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 });
    if (request.headers.get("Authorization") !== "Bearer gateway-provider-only") return new Response(null, { status: 401 });
    const body = await request.json() as { model: string; stream?: boolean; messages?: { content: string }[] };
    providerCalls++;
    const prefix = { id: crypto.randomUUID(), model: body.model, created: Math.floor(Date.now() / 1000), object: "chat.completion.chunk" };
    if (!body.stream) return Response.json({ ...prefix, object: "chat.completion", usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }] });
    const frame = (fields: unknown) => "data: " + JSON.stringify({ ...prefix, ...fields as object }) + "\n\n";
    if (body.messages?.[0]?.content === "delayed stream") {
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({ async start(controller) {
        controller.enqueue(encoder.encode(frame({ choices: [{ index: 0, delta: { content: "OK ".repeat(100) }, finish_reason: null }] })));
        await Bun.sleep(500);
        try {
          controller.enqueue(encoder.encode(frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "data: [DONE]\n\n"));
          controller.close();
        } catch { /* A cancelled transport may close before terminal usage is delivered. */ }
      } }), { headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response(frame({ choices: [{ index: 0, delta: { content: "OK" }, finish_reason: null }] }) +
      frame({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
      frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "data: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    });
  } });
  let id: string | undefined;
  try {
    const quotaResponse = await fixture.request(app, "/api/model-gateway/quotas", { cookie: fixture.cookie });
    expect(quotaResponse.status).toBe(200);
    const { accounts } = (await quotaResponse.json()).data as { accounts: { id: string; accountId: string }[] };
    const quota = accounts.find(account => account.accountId === member.id)!;
    const created = await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie, body: {
      name: "Gateway live " + crypto.randomUUID(), alias: "live-" + crypto.randomUUID(), apiKey: "gateway-provider-only", organizationIds: null,
      config: { protocol: "openai", baseURL: `http://host.docker.internal:${provider.port}/v1`, model: "gateway-fixture", contextWindow: 4096,
        inputCostPerMillion: 1_000_000, outputCostPerMillion: 1_000_000, supportsTools: false, supportsImages: false },
    } });
    expect(created.status).toBe(201);
    const model = (await created.json()).data as { id: string; alias: string; grantRevision: number };
    id = model.id;
    const tested = await fixture.request(app, `/api/model-gateway/models/${id}/test`, { cookie: fixture.cookie, body: {} });
    expect(tested.status).toBe(200);
    expect((await tested.json()).data).toMatchObject({ ok: true });
    const adminUsage = (await (await fixture.request(app, "/api/model-gateway/mine", { cookie: fixture.cookie })).json()).data;
    expect(adminUsage.quota).toMatchObject({ budget: 0, used: 0 });
    expect(adminUsage.report.totals).toMatchObject({ spend: 0, requests: 0 });
    expect((await fixture.request(app, `/api/model-gateway/models/${id}/enable`, { cookie: fixture.cookie, body: {} })).status).toBe(200);
    const issue = async (reference: string) => (await models.runtime!(scopes.get(reference)!, new Request("http://localhost/runtime", {
      headers: { Authorization: "Bearer " + reference },
    }))).key;
    const keyOne = await issue("workspace-one");
    const keyTwo = await issue("workspace-two");
    expect(keyOne).not.toBe(keyTwo);
    expect(keyOne).not.toBe(gatewayKey);
    const complete = (key: string, body: Record<string, unknown> = {}) => fixture.request(app, `/api/v1/runtime/models/${id}/chat/completions`, {
      bearer: key, body: { model: model.alias, messages: [{ role: "user", content: "OK" }], ...body },
    });
    const beforeDenied = providerCalls;
    const zeroBudget = await complete(keyOne);
    expect(zeroBudget.status).toBe(429);
    expect(await zeroBudget.json()).toMatchObject({ error: { code: "insufficient_quota", type: "insufficient_quota" } });
    expect(providerCalls).toBe(beforeDenied);
    expect((await fixture.request(app, "/api/model-gateway/quotas/batch", { method: "PATCH", cookie: fixture.cookie,
      body: { ids: [quota.id], budget: 3 } })).status).toBe(200);
    const direct = await fetch(new URL("chat/completions", gatewayURL), { method: "POST",
      headers: { Authorization: "Bearer " + keyOne, "Content-Type": "application/json" },
      body: JSON.stringify({ model: `mothership-model-${id}-r1`, messages: [{ role: "user", content: "bypass" }],
        metadata: { spend_logs_metadata: { mothershipOrganizationId: secondOrg.id } } }),
    });
    await direct.text();
    expect([401, 403]).toContain(direct.status);
    expect(providerCalls).toBe(beforeDenied);
    expect(await issue("workspace-one")).toBe(keyOne);
    const first = await complete(keyOne, { user: "forged", metadata: { mothershipOrganizationId: secondOrg.id }, api_base: "https://unapproved.test" });
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("OK");
    expect((await fixture.request(app, `/api/model-gateway/models/${id}`, { method: "PATCH", cookie: fixture.cookie,
      body: { apiKey: "intentionally-invalid-candidate" } })).status).toBe(200);
    const failedCandidate = await fixture.request(app, `/api/model-gateway/models/${id}/test`, { cookie: fixture.cookie, body: {} });
    expect((await failedCandidate.json()).data).toMatchObject({ ok: false });
    expect((await fixture.request(app, `/api/model-gateway/models/${id}/enable`, { cookie: fixture.cookie, body: {} })).status).toBe(409);
    const catalog = (await (await fixture.request(app, "/api/model-gateway/models", { cookie: fixture.cookie })).json()).data as {
      models: { id: string; enabled: boolean; activeRevision: number; revision: number }[];
    };
    expect(catalog.models.find(item => item.id === id)).toMatchObject({ enabled: true, activeRevision: 1, revision: 2 });
    await settled(async () => await native.userSpend("mothership:" + member.id) >= 4 &&
      (await native.usage({ from: new Date(Date.now() - 60_000).toISOString(), to: new Date().toISOString(), userId: "mothership:" + member.id })).some(row => row.spend === 4));
    const exhausted = await complete(keyTwo);
    expect(exhausted.status).toBe(429);
    expect(await exhausted.json()).toMatchObject({ error: { code: "insufficient_quota" } });
    expect((await fixture.request(app, "/api/model-gateway/quotas/reset", { cookie: fixture.cookie, body: { ids: [quota.id] } })).status).toBe(200);
    const ownBefore = (await (await fixture.request(app, "/api/model-gateway/mine", { cookie: memberCookie })).json()).data as {
      quota: { used: number; remaining: number; resetCount: number }; report: { totals: { spend: number } };
    };
    expect(ownBefore.quota).toMatchObject({ used: 0, remaining: 3, resetCount: 1 });
    expect(ownBefore.report.totals.spend).toBe(4);
    expect((await complete(keyTwo)).status).toBe(200);
    await settled(async () => await native.userSpend("mothership:" + member.id) >= 8 &&
      (await native.usage({ from: new Date(Date.now() - 60_000).toISOString(), to: new Date().toISOString(), userId: "mothership:" + member.id })).filter(row => row.spend === 4).length === 2);
    const usage = (await (await fixture.request(app, "/api/model-gateway/usage?accountId=" + member.id, { cookie: fixture.cookie })).json()).data as {
      totals: { spend: number; inputTokens: number; outputTokens: number }; organizations: { id: string; spend: number }[];
    };
    expect(usage.totals).toMatchObject({ spend: 8, inputTokens: 6, outputTokens: 2 });
    expect(usage.organizations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: fixture.scope.organizationId, spend: 4 }), expect.objectContaining({ id: secondOrg.id, spend: 4 }),
    ]));
    expect((await fixture.request(app, "/api/model-gateway/quotas/batch", { method: "PATCH", cookie: fixture.cookie,
      body: { ids: [quota.id, crypto.randomUUID()], budget: 999 } })).status).toBe(404);
    const unchanged = (await (await fixture.request(app, "/api/model-gateway/mine", { cookie: memberCookie })).json()).data as { quota: { budget: number } };
    expect(unchanged.quota.budget).toBe(3);
    await database.db.update(gatewayAccount).set({ periodStart: new Date("2020-01-01T00:00:00Z") }).where(eq(gatewayAccount.id, quota.id));
    const rolled = await Promise.all([0, 1].map(async () => {
      const response = await fixture.request(app, "/api/model-gateway/mine", { cookie: memberCookie });
      expect(response.status).toBe(200);
      return response.json().then(body => body.data) as Promise<{ quota: { used: number; remaining: number; resetCount: number }; report: { totals: { spend: number } } }>;
    }));
    for (const result of rolled) {
      expect(result.quota).toMatchObject({ used: 0, remaining: 3, resetCount: 0 });
      expect(result.report.totals.spend).toBe(8);
    }
    const cancelled = await complete(keyOne, { stream: true, messages: [{ role: "user", content: "delayed stream" }] });
    if (cancelled.status !== 200) throw new Error(`Cancelled probe admission ${cancelled.status}: ${await cancelled.text()}`);
    expect(cancelled.status).toBe(200);
    const reader = cancelled.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    await settled(async () => await native.userSpend("mothership:" + member.id) >= 12 &&
      (await native.usage({ from: new Date(Date.now() - 60_000).toISOString(), to: new Date().toISOString(), userId: "mothership:" + member.id })).filter(row => row.spend === 4).length === 3);
    expect((await fixture.request(app, `/api/model-gateway/models/${id}`, { method: "PATCH", cookie: fixture.cookie,
      body: { organizationIds: [fixture.scope.organizationId], grantRevision: model.grantRevision } })).status).toBe(200);
    expect((await complete(keyTwo)).status).toBe(403);
    expect((await fixture.request(app, `/api/model-gateway/quotas/${quota.id}/rotate`, { cookie: fixture.cookie, body: {} })).status).toBe(200);
    expect((await complete(keyOne)).status).toBe(401);
    const rotated = await issue("workspace-one");
    expect(rotated).not.toBe(keyOne);
    scopes.delete("workspace-one");
    expect((await complete(rotated)).status).toBe(403);
  } finally {
    if (id) {
      await fixture.request(app, `/api/model-gateway/models/${id}`, { method: "PATCH", cookie: fixture.cookie, body: { enabled: false } });
      await native.deleteModel(`${id}-r1`).catch(() => undefined);
    }
    provider.stop(true);
  }
}, 120_000);
