import { useState } from "react";
import { Alert, App, Button, Card, Col, Empty, Form, Input, InputNumber, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader, ReloadOutlined, SearchOutlined, TableDateTime, WorkDrawer, usePermissions, type BrowserApi } from "@mothership/ui";
import { statuses, type Overview, type Overrides, type Plan, type Run, type Source, type Status, type Task } from "../contracts";

const path = "/api/scheduler";
const sources = { builtin: "内置模块", extension: "企业扩展" };
const labels = { running: "执行中", cancelling: "停止中", success: "成功", failed: "失败", cancelled: "已取消",
  timeout: "超时", skipped: "已跳过", interrupted: "已中断" };
const colors = { running: "processing", cancelling: "warning", success: "success", failed: "error", cancelled: "default",
  timeout: "error", skipped: "default", interrupted: "warning" };
const options = statuses.map(value => ({ value, label: labels[value] }));
function state(value?: Status) {
  return value ? <Tag color={colors[value]}>{labels[value]}</Tag> : <Typography.Text type="secondary">尚未执行</Typography.Text>;
}
function name(row: Run | Task) {
  return <div><strong>{row.title}</strong><br/><Typography.Text type="secondary">{row.key}</Typography.Text></div>;
}
function owner(row: Run | Task) {
  return <div>{row.owner}<br/><Typography.Text type="secondary">{sources[row.source]} · {row.version}</Typography.Text></div>;
}
function Settings({ task, close, save, pending, error }: {
  task: Task; close(): void; save(plan: Overrides): void; pending: boolean; error: Error | null;
}) {
  const [form] = Form.useForm<Plan>();
  const { modal } = App.useApp();
  const defaults = task.defaults;
  function reset() {
    modal.confirm({ title: "恢复「" + task.title + "」的默认计划？", content: "将移除所有覆盖，之后跟随当前版本的默认计划。",
      okText: "恢复默认", cancelText: "取消", onOk: () => save({ enabled: null, cron: null, timeoutSeconds: null }) });
  }
  return <WorkDrawer open title={"任务设置 · " + task.title} onClose={close} onSubmit={() => form.submit()} submitting={pending}>
    <Form layout="vertical" form={form} initialValues={{ cron: task.cron, timeoutSeconds: task.timeoutSeconds, enabled: task.enabled }}
      onFinish={values => save({ cron: values.cron === task.cron ? task.overrides.cron : values.cron,
        timeoutSeconds: values.timeoutSeconds === task.timeoutSeconds ? task.overrides.timeoutSeconds : values.timeoutSeconds,
        enabled: values.enabled === task.enabled ? task.overrides.enabled : values.enabled })}>
      <Form.Item label="启用自动调度" name="enabled" valuePropName="checked" extra="暂停后仍可手动执行，不中断当前运行。"><Switch/></Form.Item>
      <Form.Item label="执行周期（北京时间）" name="cron" rules={[{ required: true, whitespace: true, message: "请输入五段 Cron" }]}
        extra="分 时 日 月 周。例如 0 2 * * * 表示每天凌晨 2 点。"><Input maxLength={128}/></Form.Item>
      <Form.Item label="超时时间（秒）" name="timeoutSeconds" rules={[{ required: true, type: "integer", min: 1, max: 3600, message: "请输入 1 至 3600 的整数" }]}>
        <InputNumber min={1} max={3600}/></Form.Item>
      <Typography.Paragraph type="secondary">默认计划：{defaults.enabled ? "启用" : "暂停"} · {defaults.cron} · {defaults.timeoutSeconds} 秒</Typography.Paragraph>
      <Button disabled={pending} onClick={reset}>恢复默认</Button>
    </Form>
    {error && <Alert type="error" title={error.message}/>}
  </WorkDrawer>;
}

/** 当前清单按生效版本展示；历史可独立查询已经移除或停用的任务。 */
export function SchedulerPage({ api, initialOwner }: { api: BrowserApi; initialOwner?: string }) {
  const { modal, message } = App.useApp();
  const permissions = usePermissions();
  const manage = !!permissions["scheduler.manage"], run = !!permissions["scheduler.run"];
  const client = useQueryClient();
  const [history, showHistory] = useState(false);
  const [source, setSource] = useState<Source | undefined>(initialOwner ? "extension" : undefined);
  const [ownerId, setOwner] = useState(initialOwner);
  const [taskId, setTask] = useState<string>();
  const [status, setStatus] = useState<Status>();
  const [query, setQuery] = useState("");
  const [editing, edit] = useState<Task>();
  const [page, setPage] = useState(1);
  const overview = useQuery({ queryKey: [path, "tasks"], queryFn: ({ signal }) => api<Overview>(path + "/tasks", "GET", undefined, signal),
    refetchInterval: q => q.state.data?.tasks.some(t => t.active) ? 2000 : 15000 });
  const tasks = overview.data?.tasks ?? [];
  const filtered = tasks.filter(t => (!source || t.source === source) && (!ownerId || t.ownerId === ownerId));
  const visible = filtered.filter(t => (!status || (t.active?.status ?? t.last?.status) === status) &&
    `${t.title} ${t.key}`.toLowerCase().includes(query.trim().toLowerCase()));
  const filters = { ...(source && { source }), ...(ownerId && { ownerId }), ...(status && { status }), ...(taskId && { taskId }) };
  const records = useQuery({ queryKey: [path, "runs", filters, page], enabled: history, refetchInterval: 5000,
    queryFn: ({ signal }) => api.page<Run>(path + "/runs", { page, filters }, signal) });
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  const change = useMutation({
    mutationFn: ({ task, action, plan }: { task: Task; action?: "run" | "stop"; plan?: Overrides }) =>
      api(`${path}/tasks/${task.id}${action ? "/" + action : ""}`, action ? "POST" : "PUT",
        action === "stop" ? { runId: task.active!.id } : { revision: task.revision, ...plan }),
    onSuccess(_, { action }) {
      edit(undefined);
      void message.success(action === "run" ? "已开始执行" : action === "stop" ? "已请求停止" : "已保存调度计划");
    },
    onError(error) { if (!editing) void message.error(error.message); },
    onSettled: refresh,
  });
  function confirm(task: Task, action: "run" | "stop" | "toggle") {
    const title = action === "run" ? "立即执行" : action === "stop" ? "停止执行" : task.enabled ? "暂停调度" : "启用调度";
    modal.confirm({ title: `${title}「${task.title}」？`, okText: title, cancelText: "取消",
      content: action === "run" ? "按任务自身权限执行一次。模型调用会消耗扩展预算。" : action === "stop" ? "发送取消信号，任务退出前不能再次执行。"
        : task.enabled ? "不再自动执行，不影响本次运行。" : `将按 ${task.cron}（北京时间）执行，不补跑。`,
      onOk: () => change.mutate(action === "toggle" ? { task, plan: { ...task.overrides, enabled: !task.enabled } } : { task, action }) });
  }
  function tab(runs: boolean, id?: string) {
    showHistory(runs); setPage(1); setTask(id); setStatus(undefined);
  }
  const owners = new Map(tasks.filter(t => !source || t.source === source).map(t => [t.ownerId, t.owner]));
  const error = overview.error ?? (history && records.error);
  return <div className="ms-page">
    <PageHeader title="调度中心" description="计划按北京时间执行，记录时间按本地时区显示。同一任务不会并发，错过不补跑。"
      extra={<Button icon={<ReloadOutlined/>} loading={overview.isFetching || records.isFetching} onClick={() => void refresh()}>刷新</Button>}/>
    {error && <Alert type="error" showIcon title={error.message}/>}
    {!!overview.data?.unavailable.length && <Alert type="warning" showIcon title="部分扩展的任务未注册"
      description={`${overview.data.unavailable.join("、")}：请检查任务声明和数据库，修复后重启控制层。其他来源仍可调度。`}/>}
    <Row gutter={[12, 12]}>{["全部任务", "执行中", "今日成功", "今日失败"].map((title, i) =>
      <Col key={title} xs={12} md={6}><Card size="small"><Statistic title={title} value={overview.data ?
        [tasks.length, tasks.filter(t => t.active).length, overview.data.success, overview.data.failed][i] : "—"}/></Card></Col>)}</Row>
    <Tabs activeKey={history ? "runs" : "tasks"} onChange={value => tab(value === "runs")} items={[
      { key: "tasks", label: "定时任务" }, { key: "runs", label: "执行记录" }]}/>
    <div className="ms-toolbar">
      <Select aria-label="任务来源" allowClear placeholder="全部来源" value={source} options={Object.entries(sources).map(([value, label]) => ({ value, label }))}
        onChange={value => { setSource(value as Source); setOwner(undefined); setTask(undefined); setPage(1); }}/>
      <Select aria-label="所属模块或扩展" allowClear placeholder="全部模块和扩展" style={{ width: 188 }} value={ownerId}
        options={Array.from(owners, ([value, label]) => ({ value, label }))} onChange={value => { setOwner(value); setTask(undefined); setPage(1); }}/>
      <Select aria-label="执行状态" allowClear placeholder="全部状态" value={status} options={options}
        onChange={value => { setStatus(value); setPage(1); }}/>
      {history ? <Select aria-label="任务" allowClear placeholder="全部任务" style={{ width: 200 }} value={taskId}
        options={filtered.map(t => ({ label: t.title, value: t.id }))} onChange={value => { setTask(value); setPage(1); }}/>
        : <Input aria-label="搜索任务" prefix={<SearchOutlined/>} placeholder="搜索任务名或标识" allowClear style={{ width: 220 }} value={query}
            onChange={e => { setQuery(e.target.value); setPage(1); }}/>}
      {(ownerId || source || taskId || status || query) && <Button type="link" onClick={() => {
        setOwner(undefined); setSource(undefined); setStatus(undefined); setTask(undefined); setQuery(""); setPage(1);
      }}>清空筛选</Button>}
    </div>
    {history ? <Table<Run> rowKey="id" loading={records.isPending} dataSource={records.data?.data} scroll={{ x: 1150 }}
      pagination={{ current: page, total: records.data?.pagination.total, pageSize: 20, showSizeChanger: false, onChange: setPage }}
      locale={{ emptyText: "近 30 天没有符合条件的记录" }} columns={[
        { title: "任务", render: (_, row) => name(row), width: 175 }, { title: "所属模块", render: (_, row) => owner(row), width: 165 },
        { title: "触发方式", render: (_, row) => row.trigger === "manual" ? <>手动<br/>{row.actorId}</> : "自动", width: 155 },
        { title: "状态", render: (_, row) => state(row.status), width: 100 },
        { title: "计划时间", render: (_, row) => <TableDateTime value={row.scheduledAt}/>, width: 130 },
        { title: "开始时间", render: (_, row) => <TableDateTime value={row.startedAt}/>, width: 130 },
        { title: "结束时间", render: (_, row) => <TableDateTime value={row.finishedAt}/>, width: 130 },
        { title: "说明", render: (_, row) => row.reason ?? "—" },
      ]}/> : <Table<Task> rowKey="id" loading={overview.isPending} dataSource={visible} scroll={{ x: 1030 }}
      pagination={{ current: page, pageSize: 20, showSizeChanger: false, onChange: setPage }}
      locale={{ emptyText: <Empty description={tasks.length ? "没有匹配的任务" : "暂无定时任务。启用声明了任务的扩展并重启控制台后，任务会显示在这里。"}/> }}
      columns={[
        { title: "任务名称", width: 175, render: (_, row) => name(row) }, { title: "所属模块", width: 150, render: (_, row) => owner(row) },
        { title: "执行周期", width: 140, render: (_, row) => <>{row.cron}<br/><Typography.Text type="secondary">超时 {row.timeoutSeconds} 秒</Typography.Text></> },
        { title: "最近执行", width: 125, render: (_, row) => <>{state(row.active?.status ?? row.last?.status)}<br/><TableDateTime value={row.last?.scheduledAt}/></> },
        { title: "下次执行", width: 125, render: (_, row) => <TableDateTime value={row.next}/> },
        { title: "自动调度", width: 100, render: (_, row) => <Switch aria-label={row.title + "自动调度"} checked={row.enabled} disabled={!manage || change.isPending} onChange={() => confirm(row, "toggle")}/> },
        { title: "操作", fixed: "right", width: 155, render: (_, row) => <Space size={8} wrap>
          {run && <Button type="link" danger={!!row.active} disabled={change.isPending || row.active?.status === "cancelling"}
            onClick={() => confirm(row, row.active ? "stop" : "run")}>{row.active ? "停止" : "执行"}</Button>}
          {manage && <Button type="link" disabled={change.isPending} onClick={() => { change.reset(); edit(row); }}>设置</Button>}
          <Button type="link" onClick={() => tab(true, row.id)}>记录</Button>
        </Space> },
      ]}/>}
    {editing && <Settings task={editing} close={() => edit(undefined)} pending={change.isPending} error={change.error}
      save={plan => change.mutate({ task: editing, plan })}/>}
  </div>;
}
