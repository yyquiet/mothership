import { describe, expect, test } from "bun:test";
import type { GatewayModel, QuotaAccount } from "../../contracts";
import { testRequestId, canEnableCandidate, currency, hasWorkbenchGrant, matchesModelSearch, matchesModelStatus, modelPrice, nextModelAction, previewQuota, quotaAccess, quotaRows, resolveScope, usageQuery, validateUsageDates } from "../gateway-view";

const model: GatewayModel = {
  id: "model-id", name: "Writer", alias: "writer", hasApiKey: true, enabled: true, organizationIds: null,
  userIds: [], grantRevision: 1, revision: 3, activeRevision: 2, testStatus: "verified", lastError: null, testedAt: "2026-11-27T00:00:00Z",
  testResult: { ok: true, checks: (["connection", "completion", "stream", "usage"] as const).map(id => ({ id, status: "passed" as const })), testedAt: "2026-11-27T00:00:00Z" },
  config: { protocol: "openai", baseURL: "https://example.com/v1", model: "upstream", contextWindow: 1024,
    inputCostPerMillion: 1, outputCostPerMillion: 2, supportsTools: false, supportsImages: false },
};
const account: QuotaAccount = {
  id: "quota-id", accountId: "identity-id", name: "林晓", email: "lin@example.com", budget: 10, configuredBudget: null,
  used: 8, spent: 13, remaining: 2, paused: false, resetCount: 1, resetAt: null, nextResetAt: "2026-12-01T00:00:00+08:00",
  organizations: [{ id: "org-a", name: "研发", active: true }, { id: "org-b", name: "客户成功", active: true }], syncError: null,
};

describe("model gateway view rules", () => {
  test("a test receipt requires matching model, revision and result timestamp", () => {
    const receipt = { id: model.id, revision: model.revision, testedAt: model.testedAt!, requestId: "submission" };
    expect(testRequestId(model, receipt)).toBe("submission");
    expect(testRequestId(model)).toBeUndefined();
    for (const change of [{ id: "other" }, { revision: 4 }, { testedAt: "old" }, { testResult: null }])
      expect(testRequestId({ ...model, ...change }, receipt)).toBeUndefined();
  });
  test("displays RMB without applying an exchange rate to stored prices, budgets or settled spend", () => {
    expect(currency(2.5)).toMatch(/^[¥￥]2\.50$/);
    expect(currency(0.00001234)).toMatch(/^[¥￥]0\.00$/);
    expect(currency(0.04448032)).toMatch(/^[¥￥]0\.04$/);
    expect(currency(49.95551968)).toMatch(/^[¥￥]49\.96$/);
    expect(currency(0.06992506)).toMatch(/^[¥￥]0\.07$/);
    expect(modelPrice(0.00001234)).toMatch(/^[¥￥]0\.00001234$/);
    expect(currency(1000)).toMatch(/^[¥￥]1,000\.00$/);
  });
  test("only activates a verified candidate or re-enables an already verified disabled model", () => {
    expect(canEnableCandidate(model)).toBe(true);
    expect(canEnableCandidate({ ...model, activeRevision: 3 })).toBe(false);
    expect(canEnableCandidate({ ...model, activeRevision: 3, lastError: "同步失败" })).toBe(true);
    expect(canEnableCandidate({ ...model, activeRevision: 3, enabled: false })).toBe(true);
    expect(canEnableCandidate({ ...model, testStatus: "failed" })).toBe(false);
  });

  test("legacy basic verification cannot activate a tool-capable candidate", () => {
    const legacy = { ...model, config: { ...model.config, supportsTools: true } };
    expect(canEnableCandidate(legacy)).toBe(false);
    expect(matchesModelStatus(legacy, "untested")).toBe(true);
    expect(canEnableCandidate({ ...legacy, testResult: { ...model.testResult!,
      checks: [...model.testResult!.checks, { id: "tools", status: "passed" }, { id: "toolResult", status: "passed" }] } })).toBe(true);
  });

  test("filters by activation and candidate status independently", () => {
    const failedCandidate: GatewayModel = { ...model, testStatus: "failed", lastError: "probe failed",
      testResult: { ok: false, testedAt: model.testedAt!, checks: [{ id: "connection", status: "failed", message: "probe failed" }] } };
    expect(matchesModelStatus(failedCandidate, "enabled")).toBe(true);
    expect(matchesModelStatus(failedCandidate, "failed")).toBe(true);
    expect(matchesModelStatus(failedCandidate, "disabled")).toBe(false);
    expect(matchesModelStatus(failedCandidate, "configurationError")).toBe(false);
    const both = { ...failedCandidate, lastError: "sync failed" };
    expect(matchesModelStatus(both, "configurationError")).toBe(true);
    expect(matchesModelStatus(both, "failed")).toBe(true);
    expect(matchesModelStatus({ ...model, lastError: "sync failed" }, "configurationError")).toBe(true);
    expect(nextModelAction(failedCandidate)).toBe("test");
  });

  test("matchesModelSearch matches model id, name, alias, and upstream model id", () => {
    expect(matchesModelSearch(model, "")).toBe(true);
    expect(matchesModelSearch(model, "  MODEL-ID  ")).toBe(true);
    expect(matchesModelSearch(model, "writer")).toBe(true);
    expect(matchesModelSearch(model, "UPSTREAM")).toBe(true);
    expect(matchesModelSearch(model, "unknown")).toBe(false);
  });

  test("recommends grants, verification, or activation using the actual readiness conditions", () => {
    const extensionOnly = { ...model, enabled: false, organizationIds: [], extensionIds: ["extension"] };
    expect(hasWorkbenchGrant(extensionOnly)).toBe(false);
    expect(nextModelAction(extensionOnly)).toBe("grant");
    expect(nextModelAction({ ...extensionOnly, userIds: ["member"] })).toBe("enable");
    expect(nextModelAction({ ...extensionOnly, organizationIds: ["organization"] })).toBe("enable");
    expect(nextModelAction({ ...model, config: { ...model.config, supportsTools: true } })).toBe("test");
    expect(nextModelAction(model)).toBe("enable");
    expect(nextModelAction({ ...model, activeRevision: model.revision })).toBeUndefined();
  });

  test("only writes selected organizations when scope requires them", () => {
    expect(resolveScope("none", ["org-a"])).toEqual([]);
    expect(resolveScope("all", ["org-a", "org-b"])).toBeNull();
    expect(resolveScope("selected", ["org-a", "org-b"])).toEqual(["org-a", "org-b"]);
    expect(resolveScope("selected", [])).toBeUndefined();
  });

  test("uses quota resource IDs for deduplicated account rows and combines search with organization filtering", () => {
    const other = { ...account, id: "other-quota-id", accountId: "other-identity-id", email: "wu@example.com" };
    expect(quotaRows([account, account, other], " LIN ", "org-b").map(({ id }) => id)).toEqual(["quota-id"]);
    expect(quotaRows([account], "林", "another-org")).toEqual([]);
  });

  test("uses the current allowance counter for adjustments and restores the current monthly budget on reset", () => {
    expect(previewQuota(account, "budget", 12)).toBe(4);
    expect(previewQuota(account, "budget", 3)).toBe(0);
    expect(previewQuota(account, "reset")).toBe(10);
    expect(quotaAccess({ ...account, syncError: "同步失败", paused: true }).label).toBe("同步失败");
    expect(quotaAccess({ ...account, configuredBudget: 0, budget: 0 }).label).toBe("禁止调用");
  });

  test("includes both complete local dates and only accepted filters in each query scope", () => {
    const draft = { period: "custom" as const, from: "2026-11-01", to: "2026-11-27", organizationId: "org-a", accountId: "identity-id", modelId: "model-id" };
    expect(validateUsageDates(draft, "2026-11-27")).toBeUndefined();
    expect(usageQuery(draft, false)).toBe("period=custom&from=2026-11-01&to=2026-11-27&organizationId=org-a&accountId=identity-id&modelId=model-id");
    expect(usageQuery(draft, true)).toBe("period=custom&from=2026-11-01&to=2026-11-27");
    expect(usageQuery({ period: "cycle", extensionId: "ext" }, false)).toBe("period=cycle&extensionId=ext");
    expect(usageQuery({ period: "cycle", extensionId: "ext" }, true)).toBe("period=cycle");
    expect(usageQuery({ ...draft, period: "cycle" }, true)).toBe("period=cycle");
    expect(validateUsageDates({ ...draft, from: "2026-11-31" }, "2026-12-10")).toBeDefined();
    expect(validateUsageDates({ ...draft, to: "2026-11-28" }, "2026-11-27")).toBeDefined();
    expect(validateUsageDates({ ...draft, from: "2026-11-28" }, "2026-11-27")).toBeDefined();
  });
});
