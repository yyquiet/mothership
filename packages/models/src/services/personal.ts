import type { Actor } from "@mothership/identity";
import type { PersonalModelUsage, QuotaAllowance, UsageReport } from "../../contracts";
import { modelMessages } from "../errors";
import { budgetPeriod } from "./gateway-utils";

/** Isolates accounting failures so authorized members can still inspect either successful section. */
export function createPersonalModelUsage(sources: {
  now?(): Date;
  quota(accountId: string): Promise<QuotaAllowance>;
  report(actor: Actor, query: Record<string, string | undefined>, personal: boolean, now: Date): Promise<UsageReport>;
}) {
  const now = sources.now ?? (() => new Date());
  return async (actor: Actor): Promise<PersonalModelUsage> => {
    const load = (snapshot: Date) => Promise.allSettled([
      sources.quota(actor.userId), sources.report(actor, { period: "cycle" }, true, snapshot),
    ]);
    const startedAt = now();
    let sections = await load(startedAt);
    const completedAt = now();
    let period = budgetPeriod(completedAt);
    // Allowance accounts roll forward under the account lock, which can be acquired after the report's snapshot.
    if (period.start !== budgetPeriod(startedAt).start) {
      sections = await load(completedAt);
      period = budgetPeriod(now());
    }
    const [allowance, usage] = sections;
    const quota = allowance.status === "fulfilled" && Date.parse(allowance.value.nextResetAt) === Date.parse(period.nextResetAt)
      ? allowance.value : null;
    const report = usage.status === "fulfilled" && Date.parse(usage.value.from) === Date.parse(period.start) ? usage.value : null;
    return {
      quota,
      period,
      report,
      ...(!quota || !report ? { errorCodes: {
        ...(!quota ? { quota: "MODEL_PERSONAL_QUOTA_UNAVAILABLE" } : {}),
        ...(!report ? { report: "MODEL_PERSONAL_REPORT_UNAVAILABLE" } : {}),
      } } : {}),
      errors: {
        ...(!quota ? { quota: modelMessages.MODEL_PERSONAL_QUOTA_UNAVAILABLE } : {}),
        ...(!report ? { report: modelMessages.MODEL_PERSONAL_REPORT_UNAVAILABLE } : {}),
      },
    };
  };
}
