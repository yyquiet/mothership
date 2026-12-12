import { usePermissions, WorkDrawer } from "@mothership/ui";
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
  const percent = account.budget > 0 ? Math.min(100, account.used / account.budget * 100) : 0;
  const status = quotaAccess(account);
  return <Progress percent={percent} showInfo={false} status={status.color === "error" ? "exception" : "normal"}
    aria-label={`额度已用 ${currency(account.used)}，月预算 ${currency(account.budget)}`}/>;
}

function QuotaDecision({ action, api, close }: GatewayPageProps & { action: QuotaAction; close: () => void }) {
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
  const title = { budget: "调整月预算", reset: "重置额度", pause: "暂停访问", resume: "恢复访问", rotate: "轮换访问凭据", retry: "重试同步", default: "设置默认预算" }[action.kind];
  const body = <section className="gateway-stack">
      {save.error && <Alert type="error" showIcon title={save.error.message} description={action.kind === "reset" ? "请关闭窗口并检查最新的额度与同步状态，再决定是否重新重置。" : undefined}/>}
      {adjusting && <div className="gateway-field"><label htmlFor="model-gateway-budget">月预算（元）</label>
        <InputNumber id="model-gateway-budget" className="ms-full-width" min={0} max={1_000_000_000} value={budget} onChange={setBudget} disabled={save.isPending}/>
        <Typography.Text type="secondary">0 表示禁止调用；预算变更即时应用。</Typography.Text></div>}
      {action.kind === "default" && <Typography.Text>适用于继承默认值的账号（当前 {action.count} 个）及新账号。已单独设置的预算保持原值。</Typography.Text>}
      {(action.kind === "budget" || action.kind === "reset") && <>
        <Typography.Text strong>将影响 {action.accounts.length} 个账号</Typography.Text>
        <Alert showIcon type={action.kind === "reset" ? "warning" : "info"} title={action.kind === "reset" ?
          "额度计数清零，恢复一份完整月预算。历史实际消费和下次自动重置时间保留，暂停状态不会解除。" :
          "保留当前额度计数和实际消费。预算低于已用额度时，后续请求将被拒绝。"}/>
        <ul className="gateway-checklist gateway-quota-preview" aria-label="受影响账号与余额预览">{action.accounts.map((account) => <li key={account.id}>
          <strong>{account.name}</strong> <span className="ms-cell-note">{account.email}</span>
          <span className="ms-cell-note">额度已用 {currency(account.used)} / 月预算 {currency(account.budget)} · 本周期实际消费 {currency(account.spent)}</span>
          <span className="ms-cell-note">下次自动重置 {gatewayTime(account.nextResetAt)}（北京时间）</span>
          {(action.kind === "reset" || valid) && <Typography.Text strong>操作后剩余：{currency(previewQuota(account, action.kind, budget ?? undefined))}</Typography.Text>}
        </li>)}</ul>
      </>}
      {"account" in action && <>
        <Typography.Text strong>{action.account.name} · {action.account.email}</Typography.Text>
        <Typography.Text>{({ pause: "暂停后该账号无法发起新的企业模型请求。额度和历史消费保留。",
          resume: "恢复后，该账号可在现有预算和使用授权内调用企业模型。额度不会清零。",
          rotate: "旧访问凭据将失效，正在进行的调用可能中断。账号预算和历史消费保留。",
          retry: "按该账号当前的访问设置重新同步。" })[action.kind]}</Typography.Text>
      </>}
    </section>;
  if (adjusting) return <WorkDrawer open title={title} onClose={close} onSubmit={() => save.mutate()} submitText="保存预算"
    submitting={save.isPending} dirty={budget !== initialBudget} submitButtonProps={{ disabled: !valid }}>{body}</WorkDrawer>;
  return <Modal open title={title} onCancel={() => { if (!save.isPending) close(); }} onOk={() => save.mutate()} okText={adjusting ? "保存预算" : title}
    mask={{ closable: false }} confirmLoading={save.isPending} closable={!save.isPending} cancelButtonProps={{ disabled: save.isPending }}
    okButtonProps={{ disabled: adjusting && !valid || action.kind === "reset" && !!save.error, danger: action.kind === "pause" || action.kind === "rotate" || action.kind === "reset" }}>
    {body}

  </Modal>;
}

/** Administer monthly budgets once per platform account across all of its organizations. */
export function PersonalQuotas({ api }: GatewayPageProps) {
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
      <Input allowClear aria-label="搜索配额账号" className="gateway-search" placeholder="搜索姓名或邮箱" value={search}
        onChange={({ target }) => { setSearch(target.value); setSelectedIds([]); }}/>
      <Select allowClear aria-label="按组织筛选配额账号" className="gateway-select" placeholder="全部组织" value={organizationId}
        options={listing.data?.organizations.map(({ id, name }) => ({ value: id, label: name }))}
        onChange={(id) => { setOrganizationId(id); setSelectedIds([]); }}/>
      {listing.data && permissions["budget.update"] && <Button onClick={() => ask({ kind: "default", defaultBudget: listing.data.settings.defaultBudget,
        count: allAccounts.filter((account) => account.configuredBudget === null).length })}>默认预算</Button>}
    </div>
    {listing.error && <Alert type="error" showIcon title="加载个人配额失败" description={listing.error.message}
      action={<Button size="small" onClick={() => void listing.refetch()}>重试</Button>}/>}
    {listing.data && <Typography.Text type="secondary">默认月预算 {currency(listing.data.settings.defaultBudget)} · 全平台账号 · {rows.length} 个符合筛选</Typography.Text>}
    {selected.length > 0 && <div className="gateway-toolbar gateway-batch" aria-live="polite">
      <Typography.Text strong>已选 {selected.length} 个账号</Typography.Text>
      {permissions["budget.update"] && <Button disabled={selected.length > batchLimit} onClick={() => ask({ kind: "budget", accounts: selected })}>批量调整</Button>}
      {permissions["budget.reset"] && <Button danger disabled={selected.length > batchLimit} onClick={() => ask({ kind: "reset", accounts: selected })}>批量重置额度</Button>}
      <Button type="link" onClick={() => setSelectedIds([])}>取消选择</Button>
    </div>}
    {selected.length > batchLimit && <Alert type="warning" showIcon title={`每次最多操作 ${batchLimit} 个账号，请缩小筛选范围或减少勾选。`}/>}
    <Table<QuotaAccount> rowKey="id" dataSource={rows} loading={listing.isPending} pagination={false} scroll={{ x: 950 }}
      rowSelection={permissions["budget.update"] || permissions["budget.reset"] ? { columnWidth: 44, selectedRowKeys: selected.map(({ id }) => id), onChange: (keys) => setSelectedIds(keys.map(String)),
        getTitleCheckboxProps: () => ({ "aria-label": "全选当前筛选结果" }),
        getCheckboxProps: (account) => ({ "aria-label": `选择 ${account.name}（${account.email}）` }) } : undefined}
      locale={{ emptyText: listing.error ? "暂时无法加载" : "暂无匹配的账号" }} columns={[
        { title: "账号", width: 170, render: (_, account) => <><strong>{account.name}</strong><span className="ms-cell-note">{account.email}</span></> },
        { title: "所属组织", width: 160, render: (_, account) => account.organizations.map(({ name }) => name).join("、") || "—" },
        { title: "额度已用 / 月预算", width: 190, render: (_, account) => <>
          <strong>{currency(account.used)} / {currency(account.budget)}</strong><QuotaProgress account={account}/>
          <span className="ms-cell-note">{account.configuredBudget === null ? "继承默认预算" : "单独设置"}</span>
          {account.resetCount > 0 && <span className="ms-cell-note">已重置 {account.resetCount} 次 · 实际消费 {currency(account.spent)}</span>}
        </> },
        { title: "剩余额度", width: 100, render: (_, account) => currency(account.remaining) },
        { title: "访问状态", width: 145, render: (_, account) => <><QuotaAccessTag account={account}/>
          {account.syncError && permissions["budget.update"] && <Button type="link" onClick={() => ask({ kind: "retry", account })}>重试同步</Button>}</> },
        { title: "操作", width: 130, fixed: "right", render: (_, account) => <Space size={8} wrap>
          {permissions["budget.update"] && <Button type="link" onClick={() => ask({ kind: "budget", accounts: [account] })}>调整</Button>}
          {permissions["budget.reset"] && <Button type="link" onClick={() => ask({ kind: "reset", accounts: [account] })}>重置额度</Button>}
          <Button type="link" onClick={() => setDetailsId(account.id)}>详情</Button>
        </Space> },
      ]}/>
    <Typography.Text type="secondary">额度单位为元，跨组织共享，不做汇率换算。每月 1 日 00:00（北京时间）自动重置，余额不结转。</Typography.Text>
    <WorkDrawer footer={null} open={!!details} title={details ? `个人配额 · ${details.name}` : "个人配额"} onClose={() => setDetailsId(undefined)}>
      {details && <div className="gateway-stack">
        {details.syncError && <Alert type="error" showIcon title="访问设置同步失败" description={details.syncError}
          action={permissions["budget.update"] && <Button size="small" onClick={() => ask({ kind: "retry", account: details })}>重试同步</Button>}/>}
        <Descriptions column={1} size="small" items={[
          { key: "email", label: "账号", children: details.email },
          { key: "organizations", label: "所属组织", children: details.organizations.map(({ name }) => name).join("、") || "—" },
          { key: "access", label: "访问状态", children: <QuotaAccessTag account={details}/> },
          { key: "used", label: "额度已用 / 月预算", children: `${currency(details.used)} / ${currency(details.budget)}` },
          { key: "source", label: "预算来源", children: details.configuredBudget === null ? "继承默认预算" : "单独设置" },
          { key: "remaining", label: "剩余额度", children: currency(details.remaining) },
          { key: "spent", label: "本周期实际消费", children: currency(details.spent) },
          { key: "resetCount", label: "本周期手动重置", children: `${details.resetCount} 次${details.resetAt ? ` · 最近 ${gatewayTime(details.resetAt)}（北京时间）` : ""}` },
          { key: "reset", label: "下次自动重置", children: `${gatewayTime(details.nextResetAt)}（北京时间）` },
        ]}/>
        <Space size={8} wrap>
          {permissions["budget.update"] && <Button danger={!details.paused} onClick={() => ask({ kind: details.paused ? "resume" : "pause", account: details })}>{details.paused ? "恢复访问" : "暂停访问"}</Button>}
          {permissions["budget.rotate"] && <Button onClick={() => ask({ kind: "rotate", account: details })}>轮换访问凭据</Button>}
        </Space>
      </div>}
    </WorkDrawer>
    {action && <QuotaDecision action={action} api={api} close={() => setAction(undefined)}/>}
  </div>;
}
