import { currentLanguage, useT } from "@mothership/ui/i18n";
import { useState, type ReactNode } from "react";
import { Alert, Button, Card, Empty, Progress, Select, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { FailureText, CalendarInput, usePermissions, PageHeader } from "@mothership/ui";
import type { QuotaAccount, UsageBucket, UsageReport } from "../contracts";
import { count, currency, gatewayDay, type GatewayPageProps, gatewayPath, gatewayTime, type MineUsage, type ModelList, modelsPath,
  quotaAccess, type QuotaList, quotaRows, quotasPath, type UsageFilter, usageQuery, validateUsageDates } from "./gateway-view";
import { QuotaAccessTag, QuotaProgress } from "./personal-quotas";

const minePath = `${gatewayPath}/mine`;
const reportPath = `${gatewayPath}/usage`;
const defaultFilter: UsageFilter = { period: "cycle" };
const percentFormat = () => new Intl.NumberFormat(currentLanguage(), { style: "percent", maximumFractionDigits: 1 });

function useReportFilter(personal: boolean) {
  const [draft, setDraft] = useState(defaultFilter);
  const [applied, setApplied] = useState(defaultFilter);
  const draftQuery = usageQuery(draft, personal);
  const appliedQuery = usageQuery(applied, personal);
  return { draft, setDraft, applied, setApplied, draftQuery, appliedQuery };
}

function useMine(api: GatewayPageProps["api"], query = usageQuery(defaultFilter, true)) {
  return useQuery({ queryKey: [minePath, query], queryFn: ({ signal }) => api<MineUsage>(`${minePath}?${query}`, "GET", undefined, signal) });
}

type ReportChoices = { extensions: { value: string; label: string }[]; organizations: { value: string; label: string }[]; accounts: { value: string; label: string }[]; models: { value: string; label: string }[] };

function UsageFilters({ filter, choices, loading, retry }: {
  filter: ReturnType<typeof useReportFilter>; choices?: ReportChoices; loading: boolean; retry: () => void;
}) {
  const t = useT();
  const periodOptions = [{ value: "cycle", label: t("models.thisPeriod") }, { value: "custom", label: t("models.customRange") }];
  const { draft, setDraft, setApplied, draftQuery, appliedQuery } = filter;
  const [submitted, setSubmitted] = useState(false);
  const error = submitted ? validateUsageDates(draft) : undefined;
  const set = <Field extends keyof UsageFilter>(field: Field, value: UsageFilter[Field]) => {
    setSubmitted(false);
    setDraft((current) => ({ ...current, [field]: value }));
  };
  return <form noValidate className="gateway-stack gateway-filters" onSubmit={(event) => {
    event.preventDefault();
    const issue = validateUsageDates(draft);
    setSubmitted(!!issue);
    if (issue) return;
    if (draftQuery === appliedQuery) retry();
    else setApplied(draft);
  }}>
    <div className="gateway-toolbar">
      <div className="gateway-field"><label htmlFor="gateway-report-period">{t("models.dateRange")}</label>
        <Select id="gateway-report-period" value={draft.period} options={periodOptions} onChange={(value) => set("period", value)}/></div>
      {draft.period === "custom" && <>
        <div className="gateway-field"><label htmlFor="gateway-report-from">{t("models.startDate")}</label>
          <CalendarInput id="gateway-report-from" max={draft.to || gatewayDay()} value={draft.from} status={error && "error"}
            aria-invalid={!!error} aria-describedby={error ? "gateway-date-error" : undefined} onChange={date => set("from", date)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-to">{t("models.endDate")}</label>
          <CalendarInput id="gateway-report-to" min={draft.from} max={gatewayDay()} value={draft.to} status={error && "error"}
            aria-invalid={!!error} aria-describedby={error ? "gateway-date-error" : undefined} onChange={date => set("to", date)}/></div>
      </>}
      {choices && <>
        <div className="gateway-field"><label htmlFor="gateway-report-org">{t("common.organization")}</label>
          <Select id="gateway-report-org" disabled={!!draft.extensionId} showSearch allowClear optionFilterProp="label" placeholder={t("common.allOrganizations")} value={draft.organizationId}
            options={choices.organizations} onChange={(value) => set("organizationId", value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-account">{t("models.account")}</label>
          <Select id="gateway-report-account" disabled={!!draft.extensionId} showSearch allowClear optionFilterProp="label" placeholder={t("models.allAccounts")} value={draft.accountId}
            options={choices.accounts} onChange={(value) => set("accountId", value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-extension">{t("common.extensions")}</label>
          <Select id="gateway-report-extension" showSearch allowClear optionFilterProp="label" placeholder={t("models.allExtensions")} value={draft.extensionId}
            disabled={!!draft.accountId || !!draft.organizationId} options={choices.extensions} onChange={value => set("extensionId", value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-model">{t("common.models")}</label>
          <Select id="gateway-report-model" showSearch allowClear optionFilterProp="label" placeholder={t("models.allModels")} value={draft.modelId}
            options={choices.models} onChange={(value) => set("modelId", value)}/></div>
      </>}
      <Button type="primary" htmlType="submit" loading={loading}>{t("models.apply")}</Button>
    </div>
    {error && <Alert id="gateway-date-error" showIcon type="error" title={error}/>}
    <Typography.Text type="secondary" aria-live="polite">{draftQuery !== appliedQuery ? t("models.filtersChangedApplyToUpdate") :
      draft.period === "custom" ? t("models.datesUseBeijingTimeAndInclude") : t("models.thisPeriodFollowsTheCalendarMonth")}</Typography.Text>
  </form>;
}

function GroupedUsage({ title, buckets, total }: { title: string; buckets: UsageBucket[]; total: number }) {
  const t = useT();
  return <Card title={title} size="small">
    {buckets.length ? <ul className="gateway-checklist">{buckets.map((bucket) => {
      const share = total > 0 ? bucket.spend / total : 0;
      return <li key={bucket.id}>
        <div className="gateway-group-title"><strong>{bucket.name || t("common.unknown")}</strong><span>{currency(bucket.spend)} · {percentFormat().format(share)}</span></div>
        {bucket.email && <span className="ms-cell-note">{bucket.email}</span>}
        <Progress showInfo={false} percent={Math.min(100, share * 100)} aria-label={t("models.shareOfCost", { value: percentFormat().format(share) })}/>
        <div className="gateway-group-counts"><span>{t("models.input")} {count(bucket.inputTokens)} Tokens</span><span>{t("models.output")} {count(bucket.outputTokens)} Tokens</span>
          <span>{count(bucket.requests)} {t("models.requests")}</span>{bucket.pending > 0 && <span>{count(bucket.pending)} {t("models.pending")}</span>}</div>
      </li>;
    })}</ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("models.noUsageInThisRange")}/>}
  </Card>;
}

function UsageResults({ report, filter, choices }: { report: UsageReport; filter: UsageFilter; choices?: ReportChoices }) {
  const t = useT();
  const { totals } = report;
  const from = filter.period === "custom" ? filter.from : gatewayDay(new Date(report.from));
  const to = filter.period === "custom" ? filter.to : gatewayDay(new Date(report.to));
  // ISO date-only strings parse at UTC midnight. Keep the report day independent of the browser time zone.
  const day = new Intl.DateTimeFormat(currentLanguage(), { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  const scope = choices && [
    [t("common.organization"), filter.organizationId, choices.organizations], [t("models.account"), filter.accountId, choices.accounts], [t("common.extensions"), filter.extensionId, choices.extensions], [t("common.models"), filter.modelId, choices.models],
  ] as const;
  return <section className="gateway-stack" aria-label={t("models.usageSummary")}>
    <div className="gateway-toolbar gateway-context">
      <span>{filter.period === "cycle" ? t("models.thisPeriod") : t("models.customRange")} · {from && day.format(Date.parse(from))} {t("models.to")} {to && day.format(Date.parse(to))}</span>
      {scope ? scope.map(([type, id, options]) => <span key={type}>{type}{t("common.colon")}{id ? options.find(({ value }) => value === id)?.label ?? t("models.selected") : t("models.all")}</span>) : <span>{t("models.meAllOrganizations")}</span>}
      <span>{t("models.lastUpdated")} {gatewayTime(report.updatedAt)}{t("common.beijingTime")}</span>
    </div>
    <div className="gateway-metrics">
      <Card size="small"><span>{t("models.totalSpend")}</span><strong>{currency(totals.spend)}</strong></Card>
      <Card size="small"><span>{t("models.inputTokens")}</span><strong>{count(totals.inputTokens)}</strong></Card>
      <Card size="small"><span>{t("models.outputTokens")}</span><strong>{count(totals.outputTokens)}</strong></Card>
      <Card size="small"><span>{t("models.requests2")}</span><strong>{count(totals.requests)}</strong></Card>
    </div>
    {totals.pending > 0 && <Alert type="warning" showIcon title={t("models.requestsPendingSettlement", { value: count(totals.pending) })} description={t("models.pendingChargesAndTokensAreAdded")}/>}
    <Typography.Text type="secondary">{t("models.acceptedRequestsCanContinueGeneratingAnd")}</Typography.Text>
    <Typography.Text type="secondary">{t("models.estimatesUseConfiguredCnyPricesWithout")}</Typography.Text>
    <GroupedUsage title={t("models.usageByOrganization")} buckets={report.organizations} total={totals.spend}/>
    <GroupedUsage title={t("models.usageByModel")} buckets={report.models} total={totals.spend}/>
    {choices && <GroupedUsage title={t("models.usageByAccount")} buckets={report.accounts} total={totals.spend}/>}
    {choices && <GroupedUsage title={t("models.usageByExtension")} buckets={report.extensions ?? []} total={totals.spend}/>}
  </section>;
}

function ReportError({ error, retry }: { error: Error; retry: () => void }) {
  const t = useT();
  return <Alert type="error" showIcon title={t("models.couldNotLoadUsage")} description={<FailureText failure={error}/>} action={<Button size="small" onClick={retry}>{t("common.retry")}</Button>}/>;
}

/** Shows settled platform usage only for the last explicitly submitted query. */
export function AdminUsage({ api }: GatewayPageProps) {
  const t = useT();
  const permissions = usePermissions();
  const filter = useReportFilter(false);
  const quotas = useQuery({ queryKey: [quotasPath], enabled: !!permissions["budget.read"], queryFn: ({ signal }) => api<QuotaList>(quotasPath, "GET", undefined, signal) });
  const models = useQuery({ queryKey: [modelsPath], enabled: !!permissions["model.read"], queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  const report = useQuery({ queryKey: [reportPath, filter.appliedQuery], queryFn: ({ signal }) => api<UsageReport>(`${reportPath}?${filter.appliedQuery}`, "GET", undefined, signal) });
  const choices: ReportChoices = {
    extensions: Array.from(new Map([...(models.data?.extensions ?? []).map(item => [item.id, item.key] as const),
      ...(report.data?.extensions ?? []).map(item => [item.id, item.name] as const)]), ([value, label]) => ({ value, label })),
    organizations: (quotas.data?.organizations ?? models.data?.organizations ?? []).map(({ id, name }) => ({ value: id, label: name })),
    accounts: quotaRows(quotas.data?.accounts ?? []).map(({ accountId, name, email }) => ({ value: accountId, label: `${name} · ${email}` })),
    models: (models.data?.models ?? []).map(({ id, name, alias }) => ({ value: id, label: `${name} · ${alias}` })),
  };
  const optionsError = quotas.error ?? models.error;
  return <section className="gateway-stack">
    <UsageFilters filter={filter} choices={choices} loading={report.isFetching} retry={() => void report.refetch()}/>
    {optionsError && <Alert type="warning" showIcon title={t("models.someFilterOptionsUnavailable")}
      description={<FailureText failure={optionsError}/>}
      action={<Button size="small" onClick={() => { if (quotas.error) void quotas.refetch(); if (models.error) void models.refetch(); }}>{t("common.retry")}</Button>}/>}
    {report.error ? <ReportError error={report.error} retry={() => void report.refetch()}/> :
      report.data ? <UsageResults report={report.data} filter={filter.applied} choices={choices}/> : <Spin aria-label={t("models.loadingUsage")}/>}
  </section>;
}

function QuotaNotice({ account }: { account: QuotaAccount }) {
  const t = useT();
  if (account.syncError) return <Alert type="error" showIcon title={t("models.modelConfigurationSyncFailed")} description={t("models.contactYourSystemAdministratorYourWorkspace")}/>;
  if (account.paused || account.remaining <= 0 || account.budget <= 0) {
    return <Alert type="warning" showIcon title={quotaAccess(account).label} description={t("models.newEnterpriseModelCallsAreUnavailable")}/>;
  }
  return null;
}

function QuotaResetNote({ account }: { account: QuotaAccount }) {
  const t = useT();
  return <Typography.Text type="secondary">{t("models.sharedAcrossOrganizations")} {gatewayTime(account.nextResetAt)}{t("models.beijingTimeAutomaticReset")}
    {account.resetCount > 0 && t("models.manualResetsThisPeriodSpendingHistory", { count: account.resetCount })}</Typography.Text>;
}

function CurrentQuota({ account }: { account: QuotaAccount }) {
  const t = useT();
  return <section className="gateway-stack" aria-label={t("models.currentQuota")}>
    <dl className="gateway-quota-metrics">
      <div><dt>{t("models.used")}</dt><dd>{currency(account.used)}</dd></div>
      <div><dt>{t("models.monthlyBudget")}</dt><dd>{currency(account.budget)}</dd></div>
      <div><dt>{t("models.remaining2")}</dt><dd>{currency(account.remaining)}</dd></div>
    </dl>
    <div className="gateway-toolbar"><QuotaAccessTag account={account}/></div>
    <QuotaProgress account={account}/>
    <QuotaResetNote account={account}/>
    <QuotaNotice account={account}/>
  </section>;
}

/** Always reports the signed-in account's current allowance independently of historical usage filters. */
export function MyModelUsagePage({ api }: GatewayPageProps) {
  const t = useT();
  const filter = useReportFilter(true);
  const current = useMine(api);
  const usage = useMine(api, filter.appliedQuery);
  const quota = usage.data?.quota ?? current.data?.quota;
  return <section className="ms-page model-gateway">
    <PageHeader title={t("common.myUsage")} description={t("models.reviewYourEnterpriseModelQuotaAnd")}/>
    {quota ? <CurrentQuota account={quota}/> : current.error ? <Alert type="error" showIcon title={t("models.couldNotLoadCurrentQuota")}
      description={<FailureText failure={current.error}/>} action={<Button size="small" onClick={() => void current.refetch()}>{t("common.retry")}</Button>}/> : <Spin aria-label={t("models.loadingCurrentQuota")}/>}
    <Typography.Title level={4} className="ms-subheading">{t("models.usage")}</Typography.Title>
    <UsageFilters filter={filter} loading={usage.isFetching} retry={() => void usage.refetch()}/>
    {usage.error ? <ReportError error={usage.error} retry={() => void usage.refetch()}/> : usage.data ?
      <UsageResults report={usage.data.report} filter={filter.applied}/> : <Spin aria-label={t("models.loadingUsage")}/>}
  </section>;
}

function WorkbenchQuotaStrip({ account, extra }: { account?: QuotaAccount; extra: ReactNode }) {
  const t = useT();
  return <section className="workbench-quota-strip" aria-label={t("models.currentQuota")}>
    <div className="workbench-quota-strip-copy">
      <h3>{t("models.workbenchQuotaTitle")}</h3>
      {account ? <div className="workbench-quota-strip-figures">
        <Typography.Text type="secondary">{t("models.usedOfPerMonth", { value: currency(account.used), value2: currency(account.budget) })}</Typography.Text>
        <Typography.Text type="secondary">{t("models.remaining2")} {currency(account.remaining)}</Typography.Text>
        {quotaAccess(account).color === "warning" && <QuotaAccessTag account={account}/>}
        <QuotaResetNote account={account}/>
      </div> : <Spin size="small" aria-label={t("models.loadingEnterpriseModelQuota")}/>}
    </div>
    <div className="workbench-quota-strip-action">{extra}</div>
    {account && <QuotaNotice account={account}/>}
  </section>;
}

/** Optional workbench summary that never blocks entry into DSH. */
export function WorkbenchModelQuota({ api, extra }: GatewayPageProps & { extra: ReactNode }) {
  const t = useT();
  const query = useMine(api);
  if (query.error) return <Alert type="warning" showIcon title={t("models.enterpriseModelQuotaUnavailable")} description={<FailureText failure={query.error}/>} action={extra}/>;
  return <WorkbenchQuotaStrip account={query.data?.quota} extra={extra}/>;
}
