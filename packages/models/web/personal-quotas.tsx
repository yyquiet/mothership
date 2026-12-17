import { translate, useT } from "@mothership/ui/i18n";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { useState } from "react";
import { Alert, Button, Descriptions, Input, InputNumber, Modal, Progress, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QuotaAccount } from "../contracts";
import { currency, type GatewayPageProps, gatewayPath, gatewayTime, previewQuota, quotaAccess, type QuotaList, quotaRows, quotasPath } from "./gateway-view";

type QuotaAction = { kind: "budget" | "reset"; accounts: QuotaAccount[] } |
  { kind: "pause" | "resume" | "rotate" | "retry"; account: QuotaAccount } | { kind: "default"; defaultBudget: number; count: number };
const batchLimit = 200;

/** A semantic state shared by the account list, personal usage and workbench. */
export function QuotaAccessTag({ account }: { account: QuotaAccount }) {
  const status = quotaAccess(account);
  return <Tag color={status.color}>{status.label}</Tag>;
}

/** Usage is capped visually while the number still discloses charges over budget. */
export function QuotaProgress({ account }: { account: QuotaAccount }) {
  const t = useT();
  const percent = account.budget > 0 ? Math.min(100, account.used / account.budget * 100) : 0;
  const status = quotaAccess(account);
  return <Progress percent={percent} showInfo={false} status={status.color === "error" ? "exception" : "normal"}
    aria-label={t("models.usedOfPerMonth", { value: currency(account.used), value2: currency(account.budget) })}/>;
}

function QuotaDecision({ action, api, close }: GatewayPageProps & { action: QuotaAction; close: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const initialBudget = action.kind === "default" ? action.defaultBudget : action.kind === "budget" && action.accounts.length === 1 ? action.accounts[0].budget : null;
  const [budget, setBudget] = useState<number | null>(initialBudget);
  const adjusting = action.kind === "budget" || action.kind === "default";
  const valid = budget !== null && Number.isFinite(budget) && budget >= 0 && budget <= 1_000_000_000;
  const save = useMutation({ mutationFn: async () => {
    switch (action.kind) {
      case "budget":
        if (valid) await api(`${quotasPath}/batch`, "PATCH", { ids: action.accounts.map(({ id }) => id), budget });
        break;
      case "reset": await api(`${quotasPath}/reset`, "POST", { ids: action.accounts.map(({ id }) => id) }); break;
      case "default":
        if (valid) await api(`${gatewayPath}/settings`, "PATCH", { defaultBudget: budget });
        break;
      case "rotate": await api(`${quotasPath}/${action.account.id}/rotate`, "POST"); break;
      case "pause": case "resume": case "retry":
        await api(`${quotasPath}/batch`, "PATCH", { ids: [action.account.id], paused: action.kind === "retry" ? action.account.paused : action.kind === "pause" });
        break;
    }
  }, onSuccess: close, onSettled: async () => {
    await Promise.all([client.invalidateQueries({ queryKey: [quotasPath] }), client.invalidateQueries({ queryKey: [`${gatewayPath}/mine`] })]);
  } });
  const title = { budget: t("models.adjustMonthlyBudget"), reset: t("models.resetQuota"), pause: t("models.pauseAccess"), resume: t("models.resumeAccess"), rotate: t("models.rotateCredentials"), retry: t("models.retrySync"), default: t("models.setDefaultBudget") }[action.kind];
  const body = <section className="gateway-stack">
      {save.error && <Alert type="error" showIcon title={<FailureText failure={save.error}/>} description={action.kind === "reset" ? t("models.closeAndReviewCurrentQuotaAnd") : undefined}/>}
      {adjusting && <div className="gateway-field"><label htmlFor="model-gateway-budget">{t("models.monthlyBudgetCny2")}</label>
        <InputNumber id="model-gateway-budget" className="ms-full-width" min={0} max={1_000_000_000} value={budget} onChange={setBudget} disabled={save.isPending}/>
        <Typography.Text type="secondary">{t("models.zeroBlocksCallsChangesApplyImmediately")}</Typography.Text></div>}
      {action.kind === "default" && <Typography.Text>{t("models.appliesToAccountsUsingDefaultsCurrently")} {action.count} {t("models.andNewAccountsIndividualBudgetsAre")}</Typography.Text>}
      {(action.kind === "budget" || action.kind === "reset") && <>
        <Typography.Text strong>{t("models.affects")} {action.accounts.length} {t("models.accounts")}</Typography.Text>
        <Alert showIcon type={action.kind === "reset" ? "warning" : "info"} title={action.kind === "reset" ?
          t("models.resetUsageToRestoreTheFull") :
          t("models.keepUsageAndSpendNewRequests")}/>
        <ul className="gateway-checklist gateway-quota-preview" aria-label={t("models.affectedAccountsAndBalances")}>{action.accounts.map((account) => <li key={account.id}>
          <strong>{account.name}</strong> <span className="ms-cell-note">{account.email}</span>
          <span className="ms-cell-note">{t("models.used")} {currency(account.used)} {t("models.monthlyBudget2")} {currency(account.budget)} {t("models.actualSpendThisPeriod")} {currency(account.spent)}</span>
          <span className="ms-cell-note">{t("models.nextAutomaticReset")} {gatewayTime(account.nextResetAt)}{t("common.beijingTime")}</span>
          {(action.kind === "reset" || valid) && <Typography.Text strong>{t("models.remainingAfterChange")}{currency(previewQuota(account, action.kind, budget ?? undefined))}</Typography.Text>}
        </li>)}</ul>
      </>}
      {"account" in action && <>
        <Typography.Text strong>{action.account.name} · {action.account.email}</Typography.Text>
        <Typography.Text>{({ pause: t("models.pauseNewEnterpriseModelRequestsFor"),
          resume: t("models.resumeCallsWithinCurrentBudgetAnd"),
          rotate: t("models.oldCredentialsExpireActiveCallsMay"),
          retry: t("models.syncThisAccountsCurrentAccessSettings") })[action.kind]}</Typography.Text>
      </>}
    </section>;
  if (adjusting) return <WorkDrawer open title={title} onClose={close} onSubmit={() => save.mutate()} submitText={t("models.saveBudget")}
    submitting={save.isPending} dirty={budget !== initialBudget} submitButtonProps={{ disabled: !valid }}>{body}</WorkDrawer>;
  return <Modal open title={title} onCancel={() => { if (!save.isPending) close(); }} onOk={() => save.mutate()} okText={adjusting ? t("models.saveBudget") : title}
    mask={{ closable: false }} confirmLoading={save.isPending} closable={!save.isPending} cancelButtonProps={{ disabled: save.isPending }}
    okButtonProps={{ disabled: adjusting && !valid || action.kind === "reset" && !!save.error, danger: action.kind === "pause" || action.kind === "rotate" || action.kind === "reset" }}>
    {body}

  </Modal>;
}

/** Administer monthly budgets once per platform account across all of its organizations. */
export function PersonalQuotas({ api }: GatewayPageProps) {
  const t = useT();
  const permissions = usePermissions();
  const listing = useQuery({ queryKey: [quotasPath], queryFn: ({ signal }) => api<QuotaList>(quotasPath, "GET", undefined, signal) });
  const [search, setSearch] = useState("");
  const [organizationId, setOrganizationId] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailsId, setDetailsId] = useState<string>();
  const [action, setAction] = useState<QuotaAction>();
  const allAccounts = quotaRows(listing.data?.accounts ?? []);
  const rows = quotaRows(allAccounts, search, organizationId);
  const selected = rows.filter(({ id }) => selectedIds.includes(id));
  const details = allAccounts.find(({ id }) => id === detailsId);
  const ask = (next: QuotaAction) => setAction(next);
  return <div className="gateway-stack">
    <div className="gateway-toolbar">
      <Input allowClear aria-label={t("models.searchAccounts")} className="gateway-search" placeholder={t("common.searchNameOrEmail")} value={search}
        onChange={({ target }) => { setSearch(target.value); setSelectedIds([]); }}/>
      <Select allowClear aria-label={t("models.filterAccountsByOrganization")} className="gateway-select" placeholder={t("common.allOrganizations")} value={organizationId}
        options={listing.data?.organizations.map(({ id, name }) => ({ value: id, label: name }))}
        onChange={(id) => { setOrganizationId(id); setSelectedIds([]); }}/>
      {listing.data && permissions["budget.update"] && <Button onClick={() => ask({ kind: "default", defaultBudget: listing.data.settings.defaultBudget,
        count: allAccounts.filter((account) => account.configuredBudget === null).length })}>{t("models.defaultBudget")}</Button>}
    </div>
    {listing.error && <Alert type="error" showIcon title={t("models.couldNotLoadPersonalQuotas")} description={<FailureText failure={listing.error}/>}
      action={<Button size="small" onClick={() => void listing.refetch()}>{t("common.retry")}</Button>}/>}
    {listing.data && <Typography.Text type="secondary">{t("models.defaultMonthlyBudget")} {currency(listing.data.settings.defaultBudget)} {t("models.allPlatformAccounts")} {rows.length} {t("models.matches")}</Typography.Text>}
    {selected.length > 0 && <div className="gateway-toolbar gateway-batch" aria-live="polite">
      <Typography.Text strong>{t("common.selected")} {selected.length} {t("models.accounts")}</Typography.Text>
      {permissions["budget.update"] && <Button disabled={selected.length > batchLimit} onClick={() => ask({ kind: "budget", accounts: selected })}>{t("models.bulkEdit")}</Button>}
      {permissions["budget.reset"] && <Button danger disabled={selected.length > batchLimit} onClick={() => ask({ kind: "reset", accounts: selected })}>{t("models.bulkReset")}</Button>}
      <Button type="link" onClick={() => setSelectedIds([])}>{t("common.clearSelection")}</Button>
    </div>}
    {selected.length > batchLimit && <Alert type="warning" showIcon title={t("models.selectUpToAccountsNarrowThe", { batchLimit })}/>}
    <Table<QuotaAccount> rowKey="id" dataSource={rows} loading={listing.isPending} pagination={false} scroll={{ x: 950 }}
      rowSelection={permissions["budget.update"] || permissions["budget.reset"] ? { columnWidth: 44, selectedRowKeys: selected.map(({ id }) => id), onChange: (keys) => setSelectedIds(keys.map(String)),
        getTitleCheckboxProps: () => ({ "aria-label": t("models.selectAllMatches") }),
        getCheckboxProps: (account) => ({ "aria-label": t("models.selectAccount", { name: account.name, email: account.email }) }) } : undefined}
      locale={{ emptyText: listing.error ? t("models.unableToLoad") : t("models.noMatchingAccounts") }} columns={[
        { title: t("models.account"), width: 170, render: (_, account) => <><strong>{account.name}</strong><span className="ms-cell-note">{account.email}</span></> },
        { title: t("common.organizations2"), width: 160, render: (_, account) => account.organizations.map(({ name }) => name).join(translate("common.listSeparator")) || "—" },
        { title: t("models.usedMonthlyBudget"), width: 190, render: (_, account) => <>
          <strong>{currency(account.used)} / {currency(account.budget)}</strong><QuotaProgress account={account}/>
          <span className="ms-cell-note">{account.configuredBudget === null ? t("models.inheritedDefault") : t("models.custom")}</span>
          {account.resetCount > 0 && <span className="ms-cell-note">{t("models.reset2")} {account.resetCount} {t("models.timesActualSpend")} {currency(account.spent)}</span>}
        </> },
        { title: t("models.remainingBudget"), width: 100, render: (_, account) => currency(account.remaining) },
        { title: t("models.accessStatus"), width: 145, render: (_, account) => <><QuotaAccessTag account={account}/>
          {account.syncError && permissions["budget.update"] && <Button type="link" onClick={() => ask({ kind: "retry", account })}>{t("models.retrySync")}</Button>}</> },
        { title: t("common.actions"), width: 130, fixed: "right", render: (_, account) => <Space size={8} wrap>
          {permissions["budget.update"] && <Button type="link" onClick={() => ask({ kind: "budget", accounts: [account] })}>{t("models.adjust")}</Button>}
          {permissions["budget.reset"] && <Button type="link" onClick={() => ask({ kind: "reset", accounts: [account] })}>{t("models.resetQuota")}</Button>}
          <Button type="link" onClick={() => setDetailsId(account.id)}>{t("common.details")}</Button>
        </Space> },
      ]}/>
    <Typography.Text type="secondary">{t("models.quotaIsSharedAcrossOrganizationsIn")}</Typography.Text>
    <WorkDrawer footer={null} open={!!details} title={details ? t("models.personalQuota", { name: details.name }) : t("models.personalQuotas")} onClose={() => setDetailsId(undefined)}>
      {details && <div className="gateway-stack">
        {details.syncError && <Alert type="error" showIcon title={t("models.accessSyncFailed")} description={<FailureText failure={{ code: "MODEL_SYNC_FAILED", message: details.syncError }}/>}
          action={permissions["budget.update"] && <Button size="small" onClick={() => ask({ kind: "retry", account: details })}>{t("models.retrySync")}</Button>}/>}
        <Descriptions column={1} size="small" items={[
          { key: "email", label: t("models.account"), children: details.email },
          { key: "organizations", label: t("common.organizations2"), children: details.organizations.map(({ name }) => name).join(translate("common.listSeparator")) || "—" },
          { key: "access", label: t("models.accessStatus"), children: <QuotaAccessTag account={details}/> },
          { key: "used", label: t("models.usedMonthlyBudget"), children: `${currency(details.used)} / ${currency(details.budget)}` },
          { key: "source", label: t("models.budgetSource"), children: details.configuredBudget === null ? t("models.inheritedDefault") : t("models.custom") },
          { key: "remaining", label: t("models.remainingBudget"), children: currency(details.remaining) },
          { key: "spent", label: t("models.actualSpendThisPeriod2"), children: currency(details.spent) },
          { key: "resetCount", label: t("models.manualResetsThisPeriod"), children: t("models.resetCount", { resetCount: details.resetCount, value: details.resetAt ? t("models.lastBeijingTime", { value: gatewayTime(details.resetAt) }) : "" }) },
          { key: "reset", label: t("models.nextAutomaticReset"), children: t("models.beijingTime", { value: gatewayTime(details.nextResetAt) }) },
        ]}/>
        <Space size={8} wrap>
          {permissions["budget.update"] && <Button danger={!details.paused} onClick={() => ask({ kind: details.paused ? "resume" : "pause", account: details })}>{details.paused ? t("models.resumeAccess") : t("models.pauseAccess")}</Button>}
          {permissions["budget.rotate"] && <Button onClick={() => ask({ kind: "rotate", account: details })}>{t("models.rotateCredentials")}</Button>}
        </Space>
      </div>}
    </WorkDrawer>
    {action && <QuotaDecision action={action} api={api} close={() => setAction(undefined)}/>}
  </div>;
}
