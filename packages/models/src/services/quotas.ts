import { publicModelError } from "../test-results";
import type { Actor } from "@mothership/identity";
import type { BudgetPeriod, QuotaAccount, QuotaAllowance } from "../../contracts";
import { GatewayUpstreamError, managementFailure, type LiteLlmClient } from "../adapters/gateway";
import { GatewayError, GatewayInferenceError, type GatewayDirectory } from "../gateway-types";
import type { AccountRow, createGatewayRepository } from "../repositories/gateway";
import { budgetPeriod, syncMessage, validMoney } from "./gateway-utils";

type Repository = ReturnType<typeof createGatewayRepository>;
export interface QuotaContext { repository: Repository; row: AccountRow; budget: number; used: number; period: BudgetPeriod; userId: string }

/** Serializes allowance policy and uses native lifetime spend plus a durable reset baseline. */
export function createGatewayQuotas(repository: Repository, client: LiteLlmClient, directory: GatewayDirectory,
  refresh: (accountId?: string) => Promise<void>) {
  async function withAccount<T>(accountId: string, run: (context: QuotaContext) => Promise<T>): Promise<T> {
    const outcome = await repository.locked(["account:" + accountId], async tx => {
      const period = budgetPeriod();
      let row = await tx.ensureAccount(accountId, period.start);
      const settings = await tx.settings(), budget = Number(row.budget ?? settings.defaultBudget), userId = "mothership:" + accountId;
      try {
        await client.setUser({ userId, budget: Number(row.spendBaseline) + budget });
        const spend = await client.userSpend(userId);
        if (spend + 1e-8 < Number(row.spendBaseline))
          throw new GatewayError(503, "MODEL_QUOTA_BASELINE_MISMATCH");
        if (row.periodStart.toISOString() !== period.start) {
          row = await tx.updateAccount(row.id, { periodStart: new Date(period.start), spendBaseline: String(spend), resetCount: 0, resetAt: null });
          await client.setUser({ userId, budget: spend + budget });
        }
        const pending = (await tx.credentials(accountId)).some(credential => credential.syncPending || (credential.revoked && !!credential.encryptedKey));
        if (pending && !row.syncError) row = await tx.updateAccount(row.id, { syncError: syncMessage() });
        if (!pending && row.syncError) row = await tx.updateAccount(row.id, { syncError: null });
        const result = await run({ repository: tx, row, budget, used: Math.max(0, spend - Number(row.spendBaseline)), period, userId });
        return { result };
      } catch (error) {
        if (error instanceof GatewayInferenceError) return { error };
        if (error instanceof GatewayError) {
          if (error.status === 503) await tx.updateAccount(row.id, { syncError: error.message });
          return { error };
        }
        await tx.updateAccount(row.id, { syncError: syncMessage() });
        return { error: error instanceof GatewayUpstreamError ? managementFailure(error, true) : new GatewayError(503, "MODEL_SYNC_FAILED") };
      }
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.result;
  }
  /** Retrieves the current budget and reset state without consulting spend logs. */
  async function allowance(accountId: string): Promise<QuotaAllowance> {
    const person = await directory.account(accountId);
    if (!person) throw new GatewayError(404, "MODEL_ACCOUNT_NOT_FOUND");
    return withAccount(accountId, async ({ row, budget, used, period }) => ({
      id: row.id, accountId, name: person.name, email: person.email, organizations: person.organizations,
      budget, configuredBudget: row.budget === null ? null : Number(row.budget), used, remaining: Math.max(0, budget - used),
      paused: row.paused, resetCount: row.resetCount, resetAt: row.resetAt?.toISOString() ?? null,
      nextResetAt: period.nextResetAt, syncError: row.syncError ? publicModelError(row.syncError) ?? syncMessage() : null,
    }));
  }
  async function dto(accountId: string, spent: number): Promise<QuotaAccount> {
    return { ...await allowance(accountId), spent };
  }
  async function actualSpend(accountId?: string) {
    const period = budgetPeriod();
    const rows = await client.usage({ from: period.start, to: new Date().toISOString(), ...(accountId ? { userId: "mothership:" + accountId } : {}) });
    const totals = new Map<string, number>();
    for (const row of rows) {
      if (row.test || !row.userId.startsWith("mothership:") || Date.parse(row.startedAt) < Date.parse(period.start) || Date.parse(row.startedAt) >= Date.parse(period.end)) continue;
      const id = row.userId.slice("mothership:".length);
      if (!accountId || accountId === id) totals.set(id, (totals.get(id) ?? 0) + (row.spend ?? 0));
    }
    return totals;
  }
  async function syncRows(rows: AccountRow[]) {
    let failed = false;
    for (const row of rows) {
      try { await withAccount(row.accountId, async () => undefined); await refresh(row.accountId); }
      catch { failed = true; await repository.updateAccount(row.id, { syncError: syncMessage() }); }
    }
    if (failed) throw new GatewayError(503, "MODEL_QUOTA_SYNC_PARTIAL");
  }
  return {
    withAccount, allowance,
    async list(actor: Actor) {
      const [people, organizations, settings, spend] = await Promise.all([
        directory.accounts(actor), directory.organizations(actor), repository.settings(), actualSpend(),
      ]);
      const accounts: QuotaAccount[] = [];
      // Keep administration usable for large directories without flooding LiteLLM's pool.
      for (let index = 0; index < people.length; index += 4)
        accounts.push(...await Promise.all(people.slice(index, index + 4).map(person => dto(person.id, spend.get(person.id) ?? 0))));
      return { accounts, organizations, settings: { id: settings.id, defaultBudget: Number(settings.defaultBudget) }, period: budgetPeriod() };
    },
    async mine(accountId: string) { const spend = await actualSpend(accountId); return dto(accountId, spend.get(accountId) ?? 0); },
    async update(actor: Actor, ids: string[], input: { budget?: number; paused?: boolean }) {
      if (input.budget === undefined && input.paused === undefined) throw new GatewayError(422, "MODEL_QUOTA_CHANGE_REQUIRED");
      if (input.budget !== undefined) validMoney(input.budget);
      const distinct = [...new Set(ids)], rows = await repository.accountsByIds(distinct);
      if (!distinct.length || rows.length !== distinct.length) throw new GatewayError(404, "MODEL_QUOTA_INVALID");
      await repository.locked(rows.map(row => "account:" + row.accountId), async tx => {
        await tx.authorize(actor.userId, ["budget.update"]);
        for (const row of rows) await tx.updateAccount(row.id, { ...(input.budget === undefined ? {} : { budget: String(input.budget) }),
          ...(input.paused === undefined ? {} : { paused: input.paused }) });
        await tx.audit(actor.userId, "quota.update", distinct, input);
      });
      await syncRows(rows);
      return { updated: distinct.length };
    },
    async reset(actor: Actor, ids: string[]) {
      const distinct = [...new Set(ids)], rows = await repository.accountsByIds(distinct);
      if (!distinct.length || rows.length !== distinct.length) throw new GatewayError(404, "MODEL_QUOTA_INVALID");
      for (const row of rows) await withAccount(row.accountId, async context => {
        await context.repository.authorize(actor.userId, ["budget.reset"]);
        const spend = Number(context.row.spendBaseline) + context.used;
        await context.repository.updateAccount(row.id, { spendBaseline: String(spend), resetAt: new Date(), resetCount: context.row.resetCount + 1 });
        await context.repository.audit(actor.userId, "quota.reset", [row.id], { previousUsed: context.used, budget: context.budget });
        await client.setUser({ userId: context.userId, budget: spend + context.budget });
      });
      await syncRows(rows);
      return { reset: distinct.length };
    },
    async settings(actor: Actor, defaultBudget: number) {
      validMoney(defaultBudget);
      const result = await repository.locked(["settings"], async tx => {
        await tx.authorize(actor.userId, ["budget.update"]);
        await tx.settings();
        const updated = await tx.setDefaultBudget(defaultBudget);
        await tx.audit(actor.userId, "quota.defaults", [updated.id], { defaultBudget });
        return updated;
      });
      await syncRows((await repository.accounts()).filter(row => row.budget === null));
      return { id: result.id, defaultBudget };
    },
    async reconcile() { await syncRows(await repository.accounts()); },
  };
}
