import { useState } from "react";
import { Alert, Button, Card, InputNumber, Modal, Space, Switch, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePermissions } from "@mothership/ui";
import type { ExtensionQuota, UsageReport } from "../contracts";
import { currency, gatewayPath, gatewayTime, modelsPath, type GatewayPageProps, type ModelList } from "./gateway-view";

const path = `${gatewayPath}/extension-quotas`;
function useExtensionQuotas(api: GatewayPageProps["api"], enabled: boolean) {
  return useQuery({ queryKey: [path], enabled, queryFn: ({ signal }) => api<ExtensionQuota[]>(path, "GET", undefined, signal) });
}

function Decision({ api, row, reset, close }: GatewayPageProps & { row: ExtensionQuota; reset: boolean; close(): void }) {
  const client = useQueryClient();
  const [budget, setBudget] = useState<number | null>(row.budget);
  const [paused, setPaused] = useState(row.paused);
  const save = useMutation({
    mutationFn: () => reset ? api(`${path}/${row.id}/reset`, "POST", { installationRevision: row.installationRevision, revision: row.revision })
      : api(`${path}/${row.id}`, "PATCH", { budget, paused, installationRevision: row.installationRevision, revision: row.revision }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: [path] }); close(); },
    onError: () => { void client.invalidateQueries({ queryKey: [path] }); },
  });
  return <Modal open title={(reset ? "重置本月额度" : "调整扩展预算") + " · " + row.key} onCancel={close}
    confirmLoading={save.isPending} okText={reset ? "确认重置" : "保存"} cancelText="取消" onOk={() => save.mutate()}
    okButtonProps={{ disabled: !reset && (budget === null || budget < 0 || budget > 1_000_000_000 || (budget === row.budget && paused === row.paused)) }}>
    <Space orientation="vertical" size={12} className="ms-full-width">
      {reset ? <Alert type="warning" showIcon title={`恢复本月可用额度至 ${currency(row.budget)}`} description="保留历史费用、暂停状态和下次重置时间。"/> : <>
        <Space wrap><label htmlFor="extension-budget">每月预算（元）</label>
          <InputNumber id="extension-budget" min={0} max={1_000_000_000} precision={2} value={budget} onChange={setBudget}/></Space>
        <Space><Switch aria-label="暂停调用" checked={paused} onChange={setPaused}/>暂停调用</Space>
        <Typography.Text type="secondary">本月已用 {currency(row.used)}。预算为 0 或暂停后，扩展不能发起新调用。</Typography.Text>
      </>}
      {save.error && <Alert type="error" showIcon title={save.error.message}/>}
    </Space>
  </Modal>;
}

/** 预算与个人账号分开管理，按安装实例而非触发账号计费。 */
export function ExtensionQuotas({ api }: GatewayPageProps) {
  const permissions = usePermissions();
  const rows = useExtensionQuotas(api, true);
  const [decision, setDecision] = useState<{ row: ExtensionQuota; reset: boolean }>();
  return <section className="gateway-stack">
    <Typography.Text type="secondary">每个扩展独立计费，不占用个人额度。每月 1 日零点（北京时间）自动重置。停止接收回答后，已发出的请求仍可能继续生成、计费并延迟入账。</Typography.Text>
    {rows.error && <Alert type="error" showIcon title={rows.error.message} action={<Button onClick={() => void rows.refetch()}>重试</Button>}/>}
    <Table<ExtensionQuota> rowKey="id" loading={rows.isPending} dataSource={rows.data} scroll={{ x: 780 }} pagination={{ hideOnSinglePage: true }}
      locale={{ emptyText: rows.error ? "暂时无法加载" : "尚未安装声明模型能力的控制台扩展" }} columns={[
        { title: "控制台扩展", render: (_, row) => <>{row.key}{!row.active && <span className="ms-cell-note">未运行</span>}</> },
        { title: "预算状态", render: (_, row) => row.paused ? <Tag>已暂停</Tag> : row.remaining > 0 ? <Tag color="success">可用</Tag> : <Tag color="warning">{row.budget ? "已用完" : "未分配"}</Tag> },
        { title: "月预算", render: (_, row) => currency(row.budget) },
        { title: "额度已用", render: (_, row) => currency(row.used) },
        { title: "剩余额度", render: (_, row) => currency(row.remaining) },
        { title: "操作", fixed: "right", width: 150, render: (_, row) => <Space wrap>
          {permissions["budget.update"] && <Button type="link" onClick={() => setDecision({ row, reset: false })}>调整预算</Button>}
          {permissions["budget.reset"] && <Button type="link" onClick={() => setDecision({ row, reset: true })}>重置</Button>}
        </Space> },
      ]}/>
    {decision && <Decision api={api} {...decision} close={() => setDecision(undefined)}/>}
  </section>;
}

/** 扩展详情只展示当前管理员有权读取的网关信息。 */
export function ExtensionModelSummary({ api, id }: GatewayPageProps & { id: string }) {
  const permissions = usePermissions();
  const models = useQuery({ queryKey: [modelsPath], enabled: !!permissions["model.read"],
    queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  const quotas = useExtensionQuotas(api, !!permissions["budget.read"]);
  const usage = `${gatewayPath}/usage?extensionId=${id}`;
  const report = useQuery({ queryKey: [usage], enabled: !!permissions["usage.read"],
    queryFn: ({ signal }) => api<UsageReport>(usage, "GET", undefined, signal) });
  const row = quotas.data?.find(item => item.id === id);
  const names = models.data?.models.filter(model => model.extensionIds?.includes(id)).map(model => model.name + (model.enabled ? "" : "（已停用）"));
  const error = models.error ?? quotas.error ?? report.error;
  return <Card size="small" title="模型网关" loading={models.isLoading || quotas.isLoading || report.isLoading}>
    {names && <div>已授权模型：{names.join("、") || "无"}</div>}
    {row && <div>月预算 {currency(row.budget)} · 剩余 {currency(row.remaining)}{row.paused && " · 已暂停"}<div>下次重置 {gatewayTime(row.nextResetAt)}</div></div>}
    {report.data && <div>本月消费 {currency(report.data.totals.spend)} · {report.data.totals.requests} 次请求</div>}
    {error && <Alert type="warning" title={error.message}/>}
    <Typography.Text type="secondary">模型授权和独立预算由平台在模型网关管理。</Typography.Text>
  </Card>;
}
