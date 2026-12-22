import { expect, test } from "bun:test";
import { GatewayError } from "../../gateway-types";
import { GatewayUpstreamError } from "../../adapters/gateway";
import { createGatewayRoutes } from "../../routes/gateway";
import { publicTestResult, rejectedProbe } from "../../test-results";
import { createGatewayCatalog, validateModelConfig } from "../catalog";
import { budgetPeriod, reportWindow, modelSecrets } from "../gateway-utils";
import { createExtensionModels } from "../extensions";
import { createGatewayQuotas } from "../quotas";
import { createGatewayUsage } from "../usage";
import type { ModelTestResult } from "../../../contracts";
import { modelMessages } from "../../errors";

const actor = { userId: "user", email: "test@example.test", platformAdmin: false, permissions: { "usage.read": "all" as const } };

test("跨请求共享消费查询，满载不排队，取消一个页面不影响其他页面，失败后可重试", async () => {
  const release = Promise.withResolvers<number>(), full = Promise.withResolvers<void>();
  const calls: string[] = [];
  let enabled = true;
  const repo = { async extensionState() {
    return { models: [{ enabled, active: true }], budget: { periodStart: new Date(budgetPeriod().start), revision: 1, budget: "10", spendBaseline: "0" } };
  } };
  const client = { async userSpend(id: string, signal: AbortSignal) {
    calls.push(id);
    if (calls.length === 4) full.resolve();
    if (calls.length > 4) return 11;
    const value = await release.promise;
    signal.throwIfAborted();
    if (id.endsWith(":b")) throw Error("gateway failed");
    return value;
  } };
  const models = createExtensionModels(repo as never, client as never, undefined);
  const controller = new AbortController();
  const preview = (id: string, signal = AbortSignal.timeout(3000)) => models.issues(id, signal);
  const first = preview("a", controller.signal);
  const others = [preview("a"), preview("b"), preview("c"), preview("d")];
  await full.promise;
  try {
    controller.abort();
    expect(await preview("e")).toEqual(["spendUnconfirmed"]);
    enabled = false;
    expect(await preview("a")).toEqual(["modelDisabled"]);
    expect(await models.issues("a")).toEqual(["modelDisabled"]);
    enabled = true;
  } finally { release.resolve(0); }
  expect(await first).toEqual(["spendUnconfirmed"]);
  expect(await Promise.all(others)).toEqual([[], ["gatewayUnavailable"], [], []]);
  expect(calls).toHaveLength(4);
  expect(await preview("a")).toEqual([]);
  expect(await preview("b")).toEqual(["budgetEmpty"]);
  expect(await preview("e")).toEqual(["budgetEmpty"]);
  expect(calls).toHaveLength(6);
});

test("预算修订切换不复用在途消费，旧查询晚返回不能覆盖新修订", async () => {
  let revision = 1, calls = 0;
  const started = Promise.withResolvers<void>(), previous = Promise.withResolvers<number>();
  const repo = { async extensionState() {
    return { models: [{ enabled: true, active: true }], budget: { periodStart: new Date(budgetPeriod().start), revision, budget: "10", spendBaseline: "0" } };
  } };
  const client = { async userSpend() { started.resolve(); return ++calls === 1 ? previous.promise : 1; } };
  const models = createExtensionModels(repo as never, client as never, undefined);
  const preview = () => models.issues("a", AbortSignal.timeout(3000));
  const old = preview();
  await started.promise;
  revision++;
  try { expect(await preview()).toEqual([]); } finally { previous.resolve(12); }
  expect(await old).toEqual(["budgetEmpty"]);
  expect(await preview()).toEqual([]);
  expect(calls).toBe(2);
});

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

function catalogFixture() {
  const verified: ModelTestResult = { ok: true, testedAt: new Date().toISOString(),
    checks: (["connection", "completion", "stream", "usage"] as const).map(id => ({ id, status: "passed" })) };
  const row = { id: "model", revision: 3, testedRevision: 3, config: { supportsTools: false },
    enabled: true, activeRevision: 3, testResult: verified, lastError: null as string | null };
  const repo = {
    models: async () => [row], model: async () => row, extensions: async () => [],
    locked: async (_: string[], run: (tx: unknown) => Promise<unknown>) => run(repo),
    authorize: async () => {}, audit: async () => {},
    updateModel: async (_: string, patch: object) => Object.assign(row, patch),
  };
  const state = { result: verified, sync: true, activations: 0 };
  const client = { testModel: async () => state.result, upsertModel: async () => { state.activations++; } };
  const catalog = createGatewayCatalog(repo as never, client as never, { organizations: async () => [] } as never,
    { open: () => "fixture" } as never, async () => { if (!state.sync) throw Error("private"); });
  return { catalog, state, row, verified };
}

test("partial test history cannot unlock activation or prevent listing and disabling the model", async () => {
  const { catalog, row, state, verified } = catalogFixture();
  for (const bad of [{ ok: false }, { ...verified, checks: {} }, { ...verified, checks: [null, ...verified.checks] },
    { ...verified, testedAt: "private" }]) {
    row.testResult = bad as ModelTestResult;
    const [model] = (await catalog.list(actor)).models;
    expect(model!.testStatus).not.toBe("verified");
    expect(JSON.stringify(model)).not.toContain("private");
    await expect(catalog.enable(actor, row.id)).rejects.toMatchObject({ code: "MODEL_TEST_REQUIRED" });
    await catalog.update(actor, row.id, { enabled: false });
    expect(row.enabled).toBeFalse();
  }
  expect(state.activations).toBe(0);
});

test("failed and successful retests preserve independent sync failure until activation recovers", async () => {
  const { catalog, row, state, verified } = catalogFixture();
  state.sync = false;
  await expect(catalog.enable(actor, row.id)).rejects.toMatchObject({ code: "MODEL_SYNC_FAILED" });
  state.result = { ...verified, ok: false, checks: [{ id: "connection", status: "failed", ...rejectedProbe(403) }],
    cleanupFailure: { code: "MODEL_TEST_CLEANUP_FAILED", message: "private" } };
  await catalog.test(actor, row.id);
  const [failed] = (await catalog.list(actor)).models;
  expect(failed?.lastError).toBe(modelMessages.MODEL_SYNC_FAILED);
  expect(failed?.testResult?.checks[0]?.details?.params.upstreamStatus).toBe(403);
  expect(failed?.testResult?.cleanupFailure?.message).toBe(modelMessages.MODEL_TEST_CLEANUP_FAILED);
  state.result = verified;
  await catalog.test(actor, row.id);
  expect((await catalog.list(actor)).models[0]).toMatchObject({ testStatus: "verified", enabled: true,
    lastError: modelMessages.MODEL_SYNC_FAILED, activeRevision: 3, revision: 3 });
  state.sync = true;
  await catalog.enable(actor, row.id);
  expect(row.lastError).toBeNull();
  expect(state.activations).toBe(2);
});

test("a successful test clears its own previous error but keeps a concurrent sync failure", async () => {
  const { catalog, row, state, verified } = catalogFixture();
  state.result = { ...verified, ok: false, checks: [{ id: "connection", status: "failed", ...rejectedProbe(429) }] };
  await catalog.test(actor, row.id);
  expect(row.lastError).toBe(rejectedProbe(429).message);
  state.result = verified;
  await catalog.test(actor, row.id);
  expect(row.lastError).toBeNull();
  const retest = catalog.test(actor, row.id);
  row.lastError = modelMessages.MODEL_SYNC_FAILED;
  await retest;
  expect(row.lastError).toBe(modelMessages.MODEL_SYNC_FAILED);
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

test("a sync failure written between the retest read and save waits for the model row lock", async () => {
  for (const ok of [true, false]) {
    const { row, verified } = catalogFixture();
    const result = ok ? verified : { ...verified, ok, checks: [{ id: "connection", status: "failed", ...rejectedProbe(403) }] };
    const commit = Promise.withResolvers<void>();
    let locked = false;
    let sync: Promise<void> | undefined;
    const repo = {
      model: async () => ({ ...row }),
      audit: async () => {},
      locked: async (_keys: string[], run: (tx: unknown) => Promise<void>) => {
        try {
          await run({
            authorize: async () => {},
            model: async (_id: string, options?: { forUpdate: boolean }) => {
              locked = !!options?.forUpdate;
              return { ...row };
            },
            updateModel: async (_id: string, patch: object) => {
              // A plain UPDATE from refresh waits only if the transaction selected this row FOR UPDATE.
              sync = (async () => {
                if (locked) await commit.promise;
                row.lastError = modelMessages.MODEL_SYNC_FAILED;
              })();
              Object.assign(row, patch);
            },
          });
        } finally { commit.resolve(); }
      },
    };
    const catalog = createGatewayCatalog(repo as never, { testModel: async () => result } as never, {} as never,
      { open: () => "fixture" } as never, async () => {});
    await catalog.test(actor, row.id);
    await sync;
    expect(row.lastError).toBe(modelMessages.MODEL_SYNC_FAILED);
    expect(row.testResult.ok).toBe(ok);
  }
});

test("runtime chat completions map GatewayUpstreamError to OpenAI-compatible 502/504 upstream_error", async () => {
  for (const [upstreamStatus, expectedStatus] of [[502, 502], [504, 504], [503, 502]] as const) {
    const service = {
      runtime: {
        async complete() {
          throw new GatewayUpstreamError(upstreamStatus, "secret-upstream-detail", upstreamStatus === 504 ? "timeout" : "connection");
        },
      },
    };
    const response = await createGatewayRoutes({ actor: async () => null } as never, async () => null, service as never)
      .handle(new Request("http://localhost/api/v1/runtime/models/00000000-0000-4000-8000-000000000001/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer fixture", "Content-Type": "application/json" },
        body: JSON.stringify({ model: "alias", messages: [] }),
      }));
    expect(response.status).toBe(expectedStatus);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "upstream_error", type: "upstream_error" } });
    expect(JSON.stringify(body)).not.toContain("secret-upstream-detail");
  }
});
