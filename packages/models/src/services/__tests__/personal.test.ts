import { expect, test } from "bun:test";
import { createPersonalModelUsage } from "../personal";
import type { QuotaAllowance, UsageReport } from "../../../contracts";

const actor = { userId: "mine", email: "mine@example.test", platformAdmin: false };
const quota: QuotaAllowance = { id: "quota", accountId: "mine", name: "我", email: actor.email, organizations: [],
  budget: 200, configuredBudget: null, used: 46.28, remaining: 153.72, paused: false,
  resetCount: 1, resetAt: null, nextResetAt: "2026-11-30T16:00:00.000Z", syncError: null };
const report: UsageReport = { from: "2026-11-01T00:00:00+08:00", to: "2026-11-30T16:00:00Z", updatedAt: "2026-11-30T16:00:00Z",
  totals: { spend: 68.90, inputTokens: 100, outputTokens: 25, requests: 4, pending: 1 }, organizations: [], models: [], accounts: [] };

test("personal model query binds the actor and preserves reset allowance separately from settled spend", async () => {
  const query = createPersonalModelUsage({
    now: () => new Date("2026-11-30T12:00:00Z"),
    quota: async id => { if (id !== "mine") throw new Error("wrong identity"); return quota; },
    report: async (person, filter, personal) => {
      if (person.userId !== "mine" || filter.period !== "cycle" || !personal) throw new Error("unscoped report");
      return report;
    },
  });
  const result = await query(actor);
  expect(result.quota?.used).toBe(46.28);
  expect(result.quota?.remaining).toBe(153.72);
  expect(result.report?.totals.spend).toBe(68.90);
  expect(result.report?.totals.pending).toBe(1);
  expect(result.errors).toEqual({});
});

test("a failed usage report keeps the real quota instead of replacing either value with zero", async () => {
  const query = createPersonalModelUsage({ now: () => new Date("2026-11-30T12:00:00Z"), quota: async () => quota,
    report: async () => { throw new Error("http://internal?apiKey=secret"); } });
  const result = await query(actor);
  expect(result.quota?.remaining).toBe(153.72);
  expect(result.report).toBeNull();
  expect(result.errors.report).toBeTruthy();
  expect(result.errorCodes).toEqual({ report: "MODEL_PERSONAL_REPORT_UNAVAILABLE" });
  expect(JSON.stringify(result)).not.toContain("apiKey");
});

test("quota failure keeps the settled report and does not expose underlying accounting errors", async () => {
  const query = createPersonalModelUsage({ now: () => new Date("2026-11-30T12:00:00Z"), quota: async () => { throw new Error("private-provider"); }, report: async () => report });
  const result = await query(actor);
  expect(result.quota).toBeNull();
  expect(result.report?.totals.spend).toBe(68.90);
  expect(result.errors.quota).toBeTruthy();
  expect(result.errorCodes).toEqual({ quota: "MODEL_PERSONAL_QUOTA_UNAVAILABLE" });
  expect(JSON.stringify(result)).not.toContain("private-provider");
});

test("a month boundary during accounting reloads both sections into the same new budget period", async () => {
  let time = new Date("2030-01-31T15:59:59Z");
  const query = createPersonalModelUsage({
    now: () => time,
    quota: async () => {
      const old = time.getTime() < Date.parse("2030-01-31T16:00:00Z");
      time = new Date("2030-01-31T16:00:01Z");
      return { ...quota, used: old ? 199 : 0, remaining: old ? 1 : 200,
        nextResetAt: old ? "2030-01-31T16:00:00Z" : "2030-02-28T16:00:00Z" };
    },
    report: async (_person, _filter, _personal, snapshot) => {
      const old = snapshot.getTime() < Date.parse("2030-01-31T16:00:00Z");
      return { ...report, from: old ? "2029-12-31T16:00:00Z" : "2030-01-31T16:00:00Z", to: snapshot.toISOString(),
        totals: { ...report.totals, spend: old ? 199 : 0 } };
    },
  });
  const result = await query(actor);
  expect(result.period.start).toBe("2030-01-31T16:00:00.000Z");
  expect(result.quota?.remaining).toBe(200);
  expect(result.report?.totals.spend).toBe(0);
});

test.each(["quota", "report"] as const)("personal usage discards only the %s section when it is from another period", async section => {
  const query = createPersonalModelUsage({
    now: () => new Date("2026-11-30T12:00:00Z"),
    quota: async () => section === "quota" ? { ...quota, nextResetAt: "2026-12-31T16:00:00Z" } : quota,
    report: async () => section === "report" ? { ...report, from: "2026-09-30T16:00:00Z" } : report,
  });
  const result = await query(actor);
  expect(result[section]).toBeNull();
  expect(result.errors[section]).toBeTruthy();
  expect(section === "quota" ? result.report?.totals.spend : result.quota?.remaining).toBe(section === "quota" ? 68.90 : 153.72);
});
