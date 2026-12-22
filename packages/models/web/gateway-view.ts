import { currentLanguage, translate } from "@mothership/ui/i18n";
import { isModelTestVerified } from "../contracts";
import type { BudgetPeriod, ExtensionOption, GatewayModel, GatewaySettings, OrganizationOption, QuotaAccount, UsageReport } from "../contracts";

export const gatewayPath = "/api/model-gateway";
export const modelsPath = `${gatewayPath}/models`;
export const quotasPath = `${gatewayPath}/quotas`;

/** The browser API wrapper supplies the signed-in console session. */
export interface GatewayPageProps {
  api: BrowserApi;
}

/** Model administration includes the organization directory needed for scope. */
export interface ModelList {
  configured: boolean;
  models: GatewayModel[];
  organizations: OrganizationOption[];
  extensions: ExtensionOption[];
}

/** Platform quota rows, inherited budget and the period shown by the console. */
export interface QuotaList {
  accounts: QuotaAccount[];
  organizations: OrganizationOption[];
  settings: GatewaySettings;
  period: BudgetPeriod;
}

/** The signed-in account's current budget and requested report. */
export interface MineUsage {
  quota: QuotaAccount;
  period: BudgetPeriod;
  report: UsageReport;
}

/** An unsubmitted or applied set of report filters. */
export interface UsageFilter {
  period: "cycle" | "custom";
  from?: string;
  to?: string;
  organizationId?: string;
  accountId?: string;
  extensionId?: string;
  modelId?: string;
}

export const gatewayTimeZone = "Asia/Shanghai";
const moneyFormat = () => new Intl.NumberFormat(currentLanguage(), { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const modelPriceFormat = () => new Intl.NumberFormat(currentLanguage(), { style: "currency", currency: "CNY", maximumFractionDigits: 8 });
const countFormat = () => new Intl.NumberFormat(currentLanguage());
const dayFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: gatewayTimeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const gatewayTimeFormat = () => new Intl.DateTimeFormat(currentLanguage(), {
  timeZone: gatewayTimeZone, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** The platform displays RMB at the configured 1:1 numeric convention, without foreign exchange. */
export const currency = (amount: number) => moneyFormat().format(amount);
/** Per-million model prices retain sub-cent precision independently of usage totals. */
export const modelPrice = (amount: number) => modelPriceFormat().format(amount);
export const count = (amount: number) => countFormat().format(amount);
export const gatewayDay = (date = new Date()) => dayFormat.format(date);
export const gatewayTime = (date: string) => Number.isFinite(Date.parse(date)) ? gatewayTimeFormat().format(new Date(date)) : "—";

/** Avoid replacing the serving revision until the candidate has a successful connection test. */
export function canEnableCandidate(model: GatewayModel) {
  return model.testStatus === "verified" && isModelTestVerified(model.config, model.testResult) &&
    (!model.enabled || model.activeRevision !== model.revision || !!model.lastError);
}

/** Undefined denotes invalid selected scope; null denotes all active organizations. */
export function resolveScope(mode: "none" | "all" | "selected", selected: string[]) {
  return mode === "none" ? [] : mode === "all" ? null : selected.length ? selected : undefined;
}

/** Each platform identity has one shared quota even if it appears in multiple organizations. */
export function quotaRows(accounts: QuotaAccount[], search = "", organizationId?: string) {
  const identities = new Set<string>();
  const term = search.trim().toLocaleLowerCase();
  return accounts.filter((account) => {
    if (identities.has(account.accountId)) return false;
    identities.add(account.accountId);
    return (!organizationId || account.organizations.some(({ id }) => id === organizationId)) &&
      (!term || account.name.toLocaleLowerCase().includes(term) || account.email.toLocaleLowerCase().includes(term));
  });
}

/** Keep past spend independent of the rolling allowance counter when previewing a mutation. */
export function previewQuota(account: QuotaAccount, operation: "budget" | "reset", budget = account.budget) {
  return operation === "reset" ? account.budget : Math.max(0, budget - account.used);
}

/** A failed credential sync takes precedence over the configured access policy. */
export function quotaAccess(account: QuotaAccount) {
  if (account.syncError) return { label: translate("models.syncFailed"), color: "error" };
  if (account.paused) return { label: translate("models.paused"), color: "default" };
  if (account.budget <= 0) return { label: account.configuredBudget === null ? translate("models.budgetMissing") : translate("models.callsBlocked"), color: "default" };
  if (account.remaining <= 0) return { label: translate("models.budgetExhausted"), color: "error" };
  if (account.used / account.budget >= 0.8) return { label: translate("models.nearLimit"), color: "warning" };
  return { label: translate("models.normal"), color: "success" };
}

function isCalendarDay(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

/** Report dates are inclusive calendar days in the gateway's time zone. */
export function validateUsageDates(filter: UsageFilter, today = gatewayDay()) {
  if (filter.period === "cycle") return;
  if (!isCalendarDay(filter.from) || !isCalendarDay(filter.to)) return translate("models.chooseValidStartAndEndDates");
  if (filter.from > filter.to) return translate("models.startDateMustPrecedeOrEqual");
  if (filter.to > today) return translate("models.endDateCannotBeInThe");
}

/** Only time parameters are accepted by the signed-in account's report endpoint. */
export function usageQuery(filter: UsageFilter, personal: boolean) {
  const params = new URLSearchParams({ period: filter.period });
  if (filter.period === "custom" && filter.from && filter.to) {
    params.set("from", filter.from);
    params.set("to", filter.to);
  }
  if (!personal) {
    for (const key of ["organizationId", "accountId", "extensionId", "modelId"] as const) {
      const value = filter[key];
      if (value) params.set(key, value);
    }
  }
  return params.toString();
}
import type { BrowserApi } from "@mothership/ui";

export type TestReceipt = { id: string; revision: number; testedAt: string; requestId: string };

/** A catalog refresh is not the operation that ran the test. Match all three identifiers. */
export function testRequestId(model: GatewayModel, receipt?: TestReceipt) {
  return receipt && receipt.id === model.id && receipt.revision === model.revision &&
    receipt.testedAt === model.testedAt && receipt.testedAt === model.testResult?.testedAt ? receipt.requestId : undefined;
}
