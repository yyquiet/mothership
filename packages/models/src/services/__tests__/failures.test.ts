import { expect, test } from "bun:test";
import { GatewayError } from "../../gateway-types";
import { GatewayUpstreamError } from "../../adapters/gateway";
import { createGatewayRoutes } from "../../routes/gateway";
import { publicTestResult, rejectedProbe } from "../../test-results";
import { createGatewayCatalog, validateModelConfig } from "../catalog";
import { reportWindow, modelSecrets } from "../gateway-utils";
import { createGatewayQuotas } from "../quotas";
import { createGatewayUsage } from "../usage";

const actor = { userId: "user", email: "test@example.test", platformAdmin: false, permissions: { "usage.read": "all" as const } };

test("management authentication, platform permissions and LiteLLM authentication have distinct HTTP outcomes", async () => {
  let calls = 0;
  const service = { usage: { async report() { calls++; throw new GatewayUpstreamError(401, "secret"); } } };
  const route = (current: unknown) => createGatewayRoutes({ actor: async () => current } as never, async () => null, service as never)
    .handle(new Request("http://localhost/api/model-gateway/usage"));
  const anonymous = await route(null);
  expect(anonymous.status).toBe(401);
  expect(await anonymous.json()).toMatchObject({ code: "SIGN_IN_REQUIRED" });
  const denied = await route({ ...actor, permissions: {} });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "MODEL_ACCESS_DENIED" });
  const upstream = await route(actor);
  expect(upstream.status).toBe(502);
  const failure = await upstream.json();
  expect(failure.code).toBe("MODEL_GATEWAY_AUTH_FAILED");
  expect(JSON.stringify(failure)).not.toContain("secret");
  expect(calls).toBe(1);
});

test("stored model checks drop unsupported fields, codes and stale failure data without guessing historical codes", () => {
  const old = rejectedProbe(403).message;
  const result = publicTestResult({ testedAt: new Date().toISOString(), ok: false, checks: [
    { id: "connection", status: "failed", message: old },
    { id: "connection", status: "failed", code: "MODEL_TEST_AUTH_FAILED", message: "secret", details: { params: { upstreamStatus: 429 } } },
    { id: "usage", status: "passed", message: "secret", code: "ACCOUNT_CHANGED" },
    { id: "stream", status: "failed", message: "secret", code: "MODEL_TEST_STREAM_FAILED" },
  ] });
  expect(result.checks[0]).toEqual({ id: "connection", status: "failed", message: old });
  expect(result.checks[1]?.details).toBeUndefined();
  expect(result.checks[2]).toEqual({ id: "usage", status: "passed" });
  expect(result.checks[3]?.code).toBe("MODEL_TEST_STREAM_FAILED");
  expect(JSON.stringify(result)).not.toMatch(/secret|ACCOUNT_CHANGED/);
});

test("a local decryption failure is audited and persisted without contacting the provider", async () => {
  const actions: string[] = [];
  let saved: unknown;
  const repo = {
    model: async () => ({ id: "model", apiKey: "corrupt", revision: 3 }),
    audit: async () => { actions.push("audit"); },
    locked: async (_: string[], run: (tx: unknown) => Promise<unknown>) => run(repo),
    authorize: async () => { actions.push("authorize"); },
    updateModel: async (_: string, values: unknown) => { saved = values; actions.push("save"); },
  };
  const catalog = createGatewayCatalog(repo as never, {} as never, {} as never, modelSecrets("test"), async () => {});
  const result = await catalog.test(actor, "model");
  expect(actions).toEqual(["audit", "authorize", "save"]);
  expect(result.checks[0]).toMatchObject({ code: "MODEL_CREDENTIAL_UNREADABLE", status: "failed" });
  expect(saved).toMatchObject({ testedRevision: 3, testResult: result, lastError: result.checks[0]?.message });
});

test("invalid configuration, budget and usage filters fail before contacting any upstream", async () => {
  expect(() => validateModelConfig({ baseURL: "https://provider.test/?token=private" } as never))
    .toThrow(expect.objectContaining({ code: "MODEL_URL_UNSAFE" }));
  expect(() => reportWindow({ period: "custom", from: "2026-02-30", to: "2026-03-01" }))
    .toThrow(expect.objectContaining({ code: "MODEL_USAGE_DATES_INVALID" }));
  const quotas = createGatewayQuotas({} as never, {} as never, {} as never, async () => {});
  await expect(quotas.update(actor, [], {})).rejects.toMatchObject({ code: "MODEL_QUOTA_CHANGE_REQUIRED" });
  const usage = createGatewayUsage({} as never, {} as never, {} as never);
  await expect(usage.report(actor, { accountId: "another" }, true)).rejects.toMatchObject({ code: "MODEL_USAGE_PERSONAL_FILTER" });
  await expect(usage.report(actor, { extensionId: "ext", organizationId: "org" })).rejects.toMatchObject({ code: "MODEL_USAGE_FILTER_CONFLICT" });
});

test("budget sync keeps its 503 and safe legacy description even if the provider rejects credentials", async () => {
  const saved: unknown[] = [];
  const tx = {
    settings: async () => ({ defaultBudget: 10 }),
    ensureAccount: async () => ({ id: "quota", spendBaseline: "0" }),
    updateAccount: async (_id: string, update: unknown) => { saved.push(update); },
  };
  const repository = { locked: async (_locks: string[], run: (context: unknown) => Promise<unknown>) => run(tx) };
  const client = { setUser: async () => { throw new GatewayUpstreamError(401, "provider-secret"); } };
  const quotas = createGatewayQuotas(repository as never, client as never, {} as never, async () => {});
  await expect(quotas.withAccount("account", async () => {})).rejects.toMatchObject({
    code: "MODEL_GATEWAY_AUTH_FAILED", status: 503, message: expect.stringContaining("同步失败"),
  });
  expect(saved).toEqual([{ syncError: expect.stringContaining("同步失败") }]);
  expect(JSON.stringify(saved)).not.toContain("provider-secret");
});

test("native invalid chat input retains the original response shape", async () => {
  const service = { runtime: { async complete() { throw new GatewayError(400, "MODEL_REQUEST_JSON_INVALID"); } } };
  const route = createGatewayRoutes({} as never, async () => null, service as never);
  const response = await route.handle(new Request(`http://localhost/api/v1/runtime/models/${crypto.randomUUID()}/chat/completions`,
    { method: "POST" }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "模型请求不是有效 JSON。" });
});
