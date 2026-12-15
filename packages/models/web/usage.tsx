import { useState, type ReactNode } from "react";
import { Alert, Button, Card, Empty, Input, Progress, Select, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { usePermissions, PageHeader } from "@mothership/ui";
import type { QuotaAccount, UsageBucket, UsageReport } from "../contracts";
import { count, currency, gatewayDay, type GatewayPageProps, gatewayPath, gatewayTime, type MineUsage, type ModelList, modelsPath,
  quotaAccess, type QuotaList, quotaRows, quotasPath, type UsageFilter, usageQuery, validateUsageDates } from "./gateway-view";
import { QuotaAccessTag, QuotaProgress } from "./personal-quotas";

const minePath = `${gatewayPath}/mine`;
const reportPath = `${gatewayPath}/usage`;
const defaultFilter: UsageFilter = { period: "cycle" };
const periodOptions = [{ value: "cycle", label: "本周期" }, { value: "custom", label: "自定义时间段" }];
const percentFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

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
  const { draft, setDraft, setApplied, draftQuery, appliedQuery } = filter;
  const [error, setError] = useState<string>();
  const set = <Field extends keyof UsageFilter>(field: Field, value: UsageFilter[Field]) => {
    setError(undefined);
    setDraft((current) => ({ ...current, [field]: value }));
  };
  return <form noValidate className="gateway-stack gateway-filters" onSubmit={(event) => {
    event.preventDefault();
    const issue = validateUsageDates(draft);
    setError(issue);
    if (issue) return;
    if (draftQuery === appliedQuery) retry();
    else setApplied(draft);
  }}>
    <div className="gateway-toolbar">
      <div className="gateway-field"><label htmlFor="gateway-report-period">时间范围</label>
        <Select id="gateway-report-period" value={draft.period} options={periodOptions} onChange={(value) => set("period", value)}/></div>
      {draft.period === "custom" && <>
        <div className="gateway-field"><label htmlFor="gateway-report-from">开始日期</label>
          <Input type="date" id="gateway-report-from" max={draft.to || gatewayDay()} value={draft.from ?? ""} status={error && "error"}
            aria-invalid={!!error} aria-describedby={error ? "gateway-date-error" : undefined} onChange={({ target }) => set("from", target.value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-to">结束日期</label>
          <Input type="date" id="gateway-report-to" min={draft.from} max={gatewayDay()} value={draft.to ?? ""} status={error && "error"}
            aria-invalid={!!error} aria-describedby={error ? "gateway-date-error" : undefined} onChange={({ target }) => set("to", target.value)}/></div>
      </>}
      {choices && <>
        <div className="gateway-field"><label htmlFor="gateway-report-org">组织</label>
          <Select id="gateway-report-org" disabled={!!draft.extensionId} showSearch allowClear optionFilterProp="label" placeholder="全部组织" value={draft.organizationId}
            options={choices.organizations} onChange={(value) => set("organizationId", value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-account">账号</label>
          <Select id="gateway-report-account" disabled={!!draft.extensionId} showSearch allowClear optionFilterProp="label" placeholder="全部账号" value={draft.accountId}
            options={choices.accounts} onChange={(value) => set("accountId", value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-extension">扩展</label>
          <Select id="gateway-report-extension" showSearch allowClear optionFilterProp="label" placeholder="全部扩展" value={draft.extensionId}
            disabled={!!draft.accountId || !!draft.organizationId} options={choices.extensions} onChange={value => set("extensionId", value)}/></div>
        <div className="gateway-field"><label htmlFor="gateway-report-model">模型</label>
          <Select id="gateway-report-model" showSearch allowClear optionFilterProp="label" placeholder="全部模型" value={draft.modelId}
            options={choices.models} onChange={(value) => set("modelId", value)}/></div>
      </>}
      <Button type="primary" htmlType="submit" loading={loading}>查询</Button>
    </div>
    {error && <Alert id="gateway-date-error" showIcon type="error" title={error}/>}
    <Typography.Text type="secondary" aria-live="polite">{draftQuery !== appliedQuery ? "筛选已修改，点击查询应用。" :
      draft.period === "custom" ? "日期按北京时间计算，包含结束日期。" : "本周期按北京时间的自然月计算。"}</Typography.Text>
  </form>;
}

function GroupedUsage({ title, buckets, total }: { title: string; buckets: UsageBucket[]; total: number }) {
  return <Card title={title} size="small">
    {buckets.length ? <ul className="gateway-checklist">{buckets.map((bucket) => {
      const share = total > 0 ? bucket.spend / total : 0;
      return <li key={bucket.id}>
        <div className="gateway-group-title"><strong>{bucket.name || "未知"}</strong><span>{currency(bucket.spend)} · {percentFormat.format(share)}</span></div>
        {bucket.email && <span className="ms-cell-note">{bucket.email}</span>}
        <Progress showInfo={false} percent={Math.min(100, share * 100)} aria-label={`费用占比 ${percentFormat.format(share)}`}/>
        <div className="gateway-group-counts"><span>输入 {count(bucket.inputTokens)} Tokens</span><span>输出 {count(bucket.outputTokens)} Tokens</span>
          <span>{count(bucket.requests)} 次请求</span>{bucket.pending > 0 && <span>{count(bucket.pending)} 次待结算</span>}</div>
      </li>;
    })}</ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此范围内暂无用量"/>}
  </Card>;
}

function UsageResults({ report, filter, choices }: { report: UsageReport; filter: UsageFilter; choices?: ReportChoices }) {
  const { totals } = report;
  const from = filter.period === "custom" ? filter.from : gatewayDay(new Date(report.from));
  const to = filter.period === "custom" ? filter.to : gatewayDay(new Date(report.to));
  const scope = choices && [
    ["组织", filter.organizationId, choices.organizations], ["账号", filter.accountId, choices.accounts], ["扩展", filter.extensionId, choices.extensions], ["模型", filter.modelId, choices.models],
  ] as const;
  return <section className="gateway-stack" aria-label="用量汇总">
    <div className="gateway-toolbar gateway-context">
      <span>{filter.period === "cycle" ? "本周期" : "自定义时间段"} · {from} 至 {to}</span>
      {scope ? scope.map(([type, id, options]) => <span key={type}>{type}：{id ? options.find(({ value }) => value === id)?.label ?? "已选择" : "全部"}</span>) : <span>本人 · 跨组织</span>}
      <span>最后更新 {gatewayTime(report.updatedAt)}（北京时间）</span>
    </div>
    <div className="gateway-metrics">
      <Card size="small"><span>总消耗金额</span><strong>{currency(totals.spend)}</strong></Card>
      <Card size="small"><span>输入 Tokens</span><strong>{count(totals.inputTokens)}</strong></Card>
      <Card size="small"><span>输出 Tokens</span><strong>{count(totals.outputTokens)}</strong></Card>
      <Card size="small"><span>请求数</span><strong>{count(totals.requests)}</strong></Card>
    </div>
    {totals.pending > 0 && <Alert type="warning" showIcon title={`${count(totals.pending)} 次请求待结算`} description="待结算的费用与 Tokens 会在收到用量后计入。"/>}
    <Typography.Text type="secondary">关闭页面或停止输出后，已接受的请求仍可能继续生成并结算费用。</Typography.Text>
    <Typography.Text type="secondary">金额单位为元，按配置单价估算，不做汇率换算；供应商最终账单可能不同。</Typography.Text>
    <GroupedUsage title="按组织使用统计" buckets={report.organizations} total={totals.spend}/>
    <GroupedUsage title="按模型使用统计" buckets={report.models} total={totals.spend}/>
    {choices && <GroupedUsage title="按账号使用统计" buckets={report.accounts} total={totals.spend}/>}
    {choices && <GroupedUsage title="按扩展使用统计" buckets={report.extensions ?? []} total={totals.spend}/>}
  </section>;
}

function ReportError({ error, retry }: { error: Error; retry: () => void }) {
  return <Alert type="error" showIcon title="加载用量失败" description={error.message} action={<Button size="small" onClick={retry}>重试</Button>}/>;
}

/** Shows settled platform usage only for the last explicitly submitted query. */
export function AdminUsage({ api }: GatewayPageProps) {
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
  return <section className="gateway-stack">
    <UsageFilters filter={filter} choices={choices} loading={report.isFetching} retry={() => void report.refetch()}/>
    {(quotas.error || models.error) && <Alert type="warning" showIcon title="部分筛选选项无法加载"
      action={<Button size="small" onClick={() => { if (quotas.error) void quotas.refetch(); if (models.error) void models.refetch(); }}>重试</Button>}/>}
    {report.error ? <ReportError error={report.error} retry={() => void report.refetch()}/> :
      report.data ? <UsageResults report={report.data} filter={filter.applied} choices={choices}/> : <Spin aria-label="正在加载用量"/>}
  </section>;
}

function CurrentQuota({ account, compact = false, extra }: { account: QuotaAccount; compact?: boolean; extra?: ReactNode }) {
  const status = quotaAccess(account);
  const blocked = account.paused || account.remaining <= 0 || account.budget <= 0;
  return <Card title="本周期额度" size="small" className="gateway-quota-summary">
    <section className="gateway-stack">
      <div className="gateway-toolbar gateway-quota-context"><QuotaAccessTag account={account}/>{extra}</div>
      <div className="gateway-toolbar"><span>额度已用 <strong>{currency(account.used)}</strong> / 月预算 {currency(account.budget)}</span>
        <span>剩余 <strong>{currency(account.remaining)}</strong></span></div>
      {!compact && <QuotaProgress account={account}/>}
      <Typography.Text type="secondary">跨组织共享 · {gatewayTime(account.nextResetAt)}（北京时间）自动重置
        {account.resetCount > 0 && ` · 本周期已手动重置 ${account.resetCount} 次，历史消费仍保留`}</Typography.Text>
      {account.syncError ? <Alert type="error" showIcon title="企业模型配置同步失败" description="请联系系统管理员。你仍可进入工作台。"/> :
        blocked ? <Alert type="warning" showIcon title={status.label} description="当前无法发起新的企业模型请求。你仍可进入工作台和查看历史，请联系系统管理员。"/> : null}
    </section>
  </Card>;
}

/** Always reports the signed-in account's current allowance independently of historical usage filters. */
export function MyModelUsagePage({ api }: GatewayPageProps) {
  const filter = useReportFilter(true);
  const current = useMine(api);
  const usage = useMine(api, filter.appliedQuery);
  const quota = usage.data?.quota ?? current.data?.quota;
  return <section className="ms-page model-gateway">
    <PageHeader title="我的用量" description="查看你的企业模型额度和跨组织的用量汇总。"/>
    {quota ? <CurrentQuota account={quota}/> : current.error ? <Alert type="error" showIcon title="加载本周期额度失败"
      description={current.error.message} action={<Button size="small" onClick={() => void current.refetch()}>重试</Button>}/> : <Spin aria-label="正在加载本周期额度"/>}
    <Typography.Title level={4} className="ms-subheading">使用情况</Typography.Title>
    <UsageFilters filter={filter} loading={usage.isFetching} retry={() => void usage.refetch()}/>
    {usage.error ? <ReportError error={usage.error} retry={() => void usage.refetch()}/> : usage.data ?
      <UsageResults report={usage.data.report} filter={filter.applied}/> : <Spin aria-label="正在加载用量"/>}
  </section>;
}

/** Optional workbench summary that never blocks entry into DSH. */
export function WorkbenchModelQuota({ api, extra }: GatewayPageProps & { extra: ReactNode }) {
  const query = useMine(api);
  if (query.error) return <Alert type="warning" showIcon title="暂时无法查看企业模型额度" action={extra}/>;
  if (!query.data) return <Card title="本周期额度" size="small" extra={extra}><Spin aria-label="正在加载企业模型额度"/></Card>;
  return <CurrentQuota account={query.data.quota} compact extra={extra}/>;
}
