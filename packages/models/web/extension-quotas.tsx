import { translate, useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { Alert, Button, Card, InputNumber, Modal, Space, Switch, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, usePermissions } from "@mothership/ui";
import type { ExtensionQuota, UsageReport } from "../contracts";
import { currency, gatewayPath, gatewayTime, modelsPath, type GatewayPageProps, type ModelList } from "./gateway-view";

const path = `${gatewayPath}/extension-quotas`;
function useExtensionQuotas(api: GatewayPageProps["api"], enabled: boolean) {
  return useQuery({ queryKey: [path], enabled, queryFn: ({ signal }) => api<ExtensionQuota[]>(path, "GET", undefined, signal) });
}

function Decision({ api, row, reset, close }: GatewayPageProps & { row: ExtensionQuota; reset: boolean; close(): void }) {
  const t = useT();
  const client = useQueryClient();
  const [budget, setBudget] = useState<number | null>(row.budget);
  const [paused, setPaused] = useState(row.paused);
  const save = useMutation({
    mutationFn: () => reset ? api(`${path}/${row.id}/reset`, "POST", { installationRevision: row.installationRevision, revision: row.revision })
      : api(`${path}/${row.id}`, "PATCH", { budget, paused, installationRevision: row.installationRevision, revision: row.revision }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: [path] }); close(); },
    onError: () => { void client.invalidateQueries({ queryKey: [path] }); },
  });
  return <Modal open title={(reset ? t("models.resetMonthlyBudget") : t("models.adjustExtensionBudget")) + " · " + row.key} onCancel={close}
    confirmLoading={save.isPending} okText={reset ? t("models.confirmReset") : t("common.save")} cancelText={t("common.cancel")} onOk={() => save.mutate()}
    okButtonProps={{ disabled: !reset && (budget === null || budget < 0 || budget > 1_000_000_000 || (budget === row.budget && paused === row.paused)) }}>
    <Space orientation="vertical" size={12} className="ms-full-width">
      {reset ? <Alert type="warning" showIcon title={t("models.restoreThisMonthsAvailableBudgetTo", { value: currency(row.budget) })} description={t("models.keepHistoricalCostsPauseStatusAnd")}/> : <>
        <Space wrap><label htmlFor="extension-budget">{t("models.monthlyBudgetCny")}</label>
          <InputNumber id="extension-budget" min={0} max={1_000_000_000} precision={2} value={budget} onChange={setBudget}/></Space>
        <Space><Switch aria-label={t("models.pauseCalls")} checked={paused} onChange={setPaused}/>{t("models.pauseCalls")}</Space>
        <Typography.Text type="secondary">{t("models.usedThisMonth")} {currency(row.used)}{t("models.aZeroBudgetOrPauseBlocks")}</Typography.Text>
      </>}
      {save.error && <Alert type="error" showIcon title={<FailureText failure={save.error}/>}/>}
    </Space>
  </Modal>;
}

/** 预算与个人账号分开管理，按安装实例而非触发账号计费。 */
export function ExtensionQuotas({ api }: GatewayPageProps) {
  const t = useT();
  const permissions = usePermissions();
  const rows = useExtensionQuotas(api, true);
  const [decision, setDecision] = useState<{ row: ExtensionQuota; reset: boolean }>();
  return <section className="gateway-stack">
    <Typography.Text type="secondary">{t("models.eachExtensionHasItsOwnBudget")}</Typography.Text>
    {rows.error && <Alert type="error" showIcon title={<FailureText failure={rows.error}/>} action={<Button onClick={() => void rows.refetch()}>{t("common.retry")}</Button>}/>}
    <Table<ExtensionQuota> rowKey="id" loading={rows.isPending} dataSource={rows.data} scroll={{ x: 780 }} pagination={{ hideOnSinglePage: true }}
      locale={{ emptyText: rows.error ? t("models.unableToLoad") : t("models.noInstalledExtensionsRequestingModelAccess") }} columns={[
        { title: t("common.consoleExtensions"), render: (_, row) => <>{row.key}{!row.active && <span className="ms-cell-note">{t("models.stopped")}</span>}</> },
        { title: t("models.budgetStatus"), render: (_, row) => row.paused ? <Tag>{t("models.paused")}</Tag> : row.remaining > 0 ? <Tag color="success">{t("common.available")}</Tag> : <Tag color="warning">{row.budget ? t("models.exhausted") : t("common.unassigned")}</Tag> },
        { title: t("models.monthlyBudget"), render: (_, row) => currency(row.budget) },
        { title: t("models.used"), render: (_, row) => currency(row.used) },
        { title: t("models.remainingBudget"), render: (_, row) => currency(row.remaining) },
        { title: t("common.actions"), fixed: "right", width: 150, render: (_, row) => <Space wrap>
          {permissions["budget.update"] && <Button type="link" onClick={() => setDecision({ row, reset: false })}>{t("models.adjustBudget")}</Button>}
          {permissions["budget.reset"] && <Button type="link" onClick={() => setDecision({ row, reset: true })}>{t("models.reset")}</Button>}
        </Space> },
      ]}/>
    {decision && <Decision api={api} {...decision} close={() => setDecision(undefined)}/>}
  </section>;
}

/** 扩展详情只展示当前管理员有权读取的网关信息。 */
export function ExtensionModelSummary({ api, id }: GatewayPageProps & { id: string }) {
  const t = useT();
  const permissions = usePermissions();
  const models = useQuery({ queryKey: [modelsPath], enabled: !!permissions["model.read"],
    queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  const quotas = useExtensionQuotas(api, !!permissions["budget.read"]);
  const usage = `${gatewayPath}/usage?extensionId=${id}`;
  const report = useQuery({ queryKey: [usage], enabled: !!permissions["usage.read"],
    queryFn: ({ signal }) => api<UsageReport>(usage, "GET", undefined, signal) });
  const row = quotas.data?.find(item => item.id === id);
  const names = models.data?.models.filter(model => model.extensionIds?.includes(id)).map(model => model.name + (model.enabled ? "" : t("common.disabled2")));
  const error = models.error ?? quotas.error ?? report.error;
  return <Card size="small" title={t("common.modelGateway")} loading={models.isLoading || quotas.isLoading || report.isLoading}>
    {names && <div>{t("models.authorizedModels")}{names.join(translate("common.listSeparator")) || t("common.none")}</div>}
    {row && <div>{t("models.monthlyBudget")} {currency(row.budget)} {t("models.remaining")} {currency(row.remaining)}{row.paused && t("models.paused2")}<div>{t("models.nextReset")} {gatewayTime(row.nextResetAt)}</div></div>}
    {report.data && <div>{t("models.monthlySpend")} {currency(report.data.totals.spend)} · {report.data.totals.requests} {t("models.requests")}</div>}
    {error && <Alert type="warning" title={<FailureText failure={error}/>}/>}
    <Typography.Text type="secondary">{t("models.manageModelGrantsAndIndependentBudgets")}</Typography.Text>
  </Card>;
}
