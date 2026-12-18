import { translate, translatedText, type MessageKey, useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { Alert, App, Button, Card, Col, Empty, Form, Input, InputNumber, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, PageHeader, ReloadOutlined, SearchOutlined, TableDateTime, WorkDrawer, usePermissions, type BrowserApi } from "@mothership/ui";
import { statuses, type Overview, type Overrides, type Plan, type Run, type Source, type Status, type Task } from "../contracts";

const path = "/api/scheduler";
const sourceKeys = {
  builtin: "scheduler.builtInModule",
  extension: "scheduler.enterpriseExtension",
} as const satisfies Record<Source, MessageKey>;
const statusKeys = {
  running: "scheduler.running",
  cancelling: "common.stopping2",
  success: "scheduler.succeeded",
  failed: "common.failed",
  cancelled: "scheduler.cancelled",
  timeout: "scheduler.timedOut",
  skipped: "common.skipped",
  interrupted: "scheduler.interrupted",
} as const satisfies Record<Status, MessageKey>;
const confirmations = {
  run: { title: "scheduler.confirmRun", button: "scheduler.runNow", content: "scheduler.runOnceWithTaskPermissionsModel" },
  stop: { title: "scheduler.confirmStop", button: "scheduler.stopRun", content: "scheduler.requestCancellationWaitForTheTask" },
  pause: { title: "scheduler.confirmPause", button: "scheduler.pauseSchedule", content: "scheduler.pauseAutomaticSchedulingCurrentRunContinues" },
  enable: { title: "scheduler.confirmEnable", button: "scheduler.enableSchedule", content: "scheduler.runsAtBeijingTimeMissedRuns" },
} as const;
const colors = { running: "processing", cancelling: "warning", success: "success", failed: "error", cancelled: "default",
  timeout: "error", skipped: "default", interrupted: "warning" };
function state(value?: Status) {
  return value ? <Tag color={colors[value]}>{translate(statusKeys[value])}</Tag> : <Typography.Text type="secondary">{translate("common.notStarted")}</Typography.Text>;
}
function name(row: Run | Task) {
  return <div><strong>{row.title}</strong><br/><Typography.Text type="secondary">{row.key}</Typography.Text></div>;
}
function owner(row: Run | Task) {
  return <div>{row.owner}<br/><Typography.Text type="secondary">{translate(sourceKeys[row.source])} · {row.version}</Typography.Text></div>;
}
function Settings({ task, close, save, pending, error }: {
  task: Task; close(): void; save(plan: Overrides): void; pending: boolean; error: Error | null;
}) {
  const t = useT();
  const [form] = Form.useForm<Plan>();
  const { modal } = App.useApp();
  const defaults = task.defaults;
  function reset() {
    modal.confirm({ title: translatedText("scheduler.restorePrompt", { name: task.title }), content: translatedText("scheduler.removeAllOverridesAndUseThe"),
      okText: translatedText("scheduler.restoreDefaults"), cancelText: translatedText("common.cancel"), onOk: () => save({ enabled: null, cron: null, timeoutSeconds: null }) });
  }
  return <WorkDrawer open title={t("scheduler.taskSettings") + task.title} onClose={close} onSubmit={() => form.submit()} submitting={pending}>
    <Form layout="vertical" form={form} initialValues={{ cron: task.cron, timeoutSeconds: task.timeoutSeconds, enabled: task.enabled }}
      onFinish={values => save({ cron: values.cron === task.cron ? task.overrides.cron : values.cron,
        timeoutSeconds: values.timeoutSeconds === task.timeoutSeconds ? task.overrides.timeoutSeconds : values.timeoutSeconds,
        enabled: values.enabled === task.enabled ? task.overrides.enabled : values.enabled })}>
      <Form.Item label={t("scheduler.enableAutomaticScheduling")} name="enabled" valuePropName="checked" extra={t("scheduler.youCanStillRunManuallyWhile")}><Switch/></Form.Item>
      <Form.Item label={t("scheduler.scheduleBeijingTime")} name="cron" rules={[{ required: true, whitespace: true, message: translatedText("scheduler.enterAFiveFieldCronExpression") }]}
        extra={t("scheduler.minuteHourDayMonthWeekdayFor")}><Input maxLength={128}/></Form.Item>
      <Form.Item label={t("scheduler.timeoutSeconds")} name="timeoutSeconds" rules={[{ required: true, type: "integer", min: 1, max: 3600, message: translatedText("scheduler.enterAnIntegerFrom1To") }]}>
        <InputNumber min={1} max={3600}/></Form.Item>
      <Typography.Paragraph type="secondary">{t("scheduler.defaultSchedule")}{defaults.enabled ? t("common.enable") : t("scheduler.pause")} · {defaults.cron} · {t("scheduler.timeoutDuration", { count: defaults.timeoutSeconds })}</Typography.Paragraph>
      <Button disabled={pending} onClick={reset}>{t("scheduler.restoreDefaults")}</Button>
    </Form>
    {error && <Alert type="error" title={<FailureText failure={error}/>}/>}
  </WorkDrawer>;
}

/** 当前清单按生效版本展示；历史可独立查询已经移除或停用的任务。 */
export function SchedulerPage({ api, initialOwner }: { api: BrowserApi; initialOwner?: string }) {
  const t = useT();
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
      void message.success(action === "run" ? t("scheduler.executionStarted") : action === "stop" ? t("scheduler.stopRequested") : t("scheduler.scheduleSaved"));
    },
    onSettled: refresh,
  });
  function confirm(task: Task, action: "run" | "stop" | "toggle") {
    const kind = action === "toggle" ? (task.enabled ? "pause" : "enable") : action;
    const { title, button, content } = confirmations[kind];
    modal.confirm({
      title: translatedText(title, { name: task.title }),
      okText: translatedText(button), cancelText: translatedText("common.cancel"),
      content: translatedText(content, { cron: task.cron }),
      onOk: () => change.mutate(action === "toggle" ? { task, plan: { ...task.overrides, enabled: !task.enabled } } : { task, action }) });
  }
  function tab(runs: boolean, id?: string) {
    showHistory(runs); setPage(1); setTask(id); setStatus(undefined);
  }
  const owners = new Map(tasks.filter(t => !source || t.source === source).map(t => [t.ownerId, t.owner]));
  const error = overview.error ?? (history && records.error);
  return <div className="ms-page">
    <PageHeader title={t("common.scheduler")} description={t("scheduler.schedulesUseBeijingTimeHistoryUses")}
      extra={<Button icon={<ReloadOutlined/>} loading={overview.isFetching || records.isFetching} onClick={() => void refresh()}>{t("common.refresh")}</Button>}/>
    {error && <Alert type="error" showIcon title={<FailureText failure={error}/>}/>}
    {!editing && change.error && <Alert type="error" showIcon closable onClose={() => change.reset()}
      title={<FailureText failure={change.error}/>}/>}
    {!!overview.data?.unavailable.length && <Alert type="warning" showIcon title={t("scheduler.someExtensionTasksFailedToRegister")}
      description={overview.data.registrationFailures?.length
        ? overview.data.registrationFailures.map((failure, index) =>
          <div key={index}><strong>{failure.owner}</strong> · <FailureText failure={failure}/></div>)
        : t("scheduler.checkDeclarationsAndDatabaseThenRestart", { value: overview.data.unavailable.join(translate("common.listSeparator")) })}/>}
    <Row gutter={[12, 12]}>{[t("scheduler.allTasks"), t("scheduler.running"), t("scheduler.succeededToday"), t("scheduler.failedToday")].map((title, i) =>
      <Col key={title} xs={12} md={6}><Card size="small"><Statistic title={title} value={overview.data ?
        [tasks.length, tasks.filter(t => t.active).length, overview.data.success, overview.data.failed][i] : "—"}/></Card></Col>)}</Row>
    <Tabs activeKey={history ? "runs" : "tasks"} onChange={value => tab(value === "runs")} items={[
      { key: "tasks", label: t("scheduler.scheduledTasks") }, { key: "runs", label: t("scheduler.runHistory") }]}/>
    <div className="ms-toolbar">
      <Select aria-label={t("scheduler.taskSource")} allowClear placeholder={t("scheduler.allSources")} value={source} options={Object.entries(sourceKeys).map(([value, key]) => ({ value, label: t(key) }))}
        onChange={value => { setSource(value as Source); setOwner(undefined); setTask(undefined); setPage(1); }}/>
      <Select aria-label={t("scheduler.moduleOrExtension")} allowClear placeholder={t("scheduler.allModulesAndExtensions")} style={{ width: 188 }} value={ownerId}
        options={Array.from(owners, ([value, label]) => ({ value, label }))} onChange={value => { setOwner(value); setTask(undefined); setPage(1); }}/>
      <Select aria-label={t("scheduler.runStatus")} allowClear placeholder={t("common.allStatuses")} value={status} options={statuses.map(value => ({ value, label: t(statusKeys[value]) }))}
        onChange={value => { setStatus(value); setPage(1); }}/>
      {history ? <Select aria-label={t("common.task")} allowClear placeholder={t("scheduler.allTasks")} style={{ width: 200 }} value={taskId}
        options={filtered.map(t => ({ label: t.title, value: t.id }))} onChange={value => { setTask(value); setPage(1); }}/>
        : <Input aria-label={t("scheduler.searchTasks")} prefix={<SearchOutlined/>} placeholder={t("scheduler.searchTaskNameOrKey")} allowClear style={{ width: 220 }} value={query}
            onChange={e => { setQuery(e.target.value); setPage(1); }}/>}
      {(ownerId || source || taskId || status || query) && <Button type="link" onClick={() => {
        setOwner(undefined); setSource(undefined); setStatus(undefined); setTask(undefined); setQuery(""); setPage(1);
      }}>{t("scheduler.clearFilters")}</Button>}
    </div>
    {history ? <Table<Run> rowKey="id" loading={records.isPending} dataSource={records.data?.data} scroll={{ x: 1250 }}
      pagination={{ current: page, total: records.data?.pagination.total, pageSize: 20, showSizeChanger: false, onChange: setPage }}
      locale={{ emptyText: t("scheduler.noMatchingRecordsInTheLast") }} columns={[
        { title: t("common.task"), render: (_, row) => name(row), width: 175 }, { title: t("scheduler.module"), render: (_, row) => owner(row), width: 165 },
        { title: t("scheduler.trigger"), render: (_, row) => row.trigger === "manual" ? <>{t("scheduler.manual")}<br/>{row.actorId}</> : t("common.automatic"), width: 155 },
        { title: t("common.status"), render: (_, row) => state(row.status), width: 100 },
        { title: t("scheduler.scheduled"), render: (_, row) => <TableDateTime value={row.scheduledAt}/>, width: 130 },
        { title: t("scheduler.startTime"), render: (_, row) => <TableDateTime value={row.startedAt}/>, width: 130 },
        { title: t("scheduler.endTime"), render: (_, row) => <TableDateTime value={row.finishedAt}/>, width: 130 },
        { title: t("common.notes"), render: (_, row) => row.reasonCode || row.reason
          ? <><FailureText failure={{ code: row.reasonCode, message: row.reason }}/>
            <div><Typography.Text type="secondary" copyable={{ text: row.id }}>{t("scheduler.runId")} <bdi>{row.id}</bdi></Typography.Text></div></>
          : "—" },
      ]}/> : <Table<Task> rowKey="id" loading={overview.isPending} dataSource={visible} scroll={{ x: 1030 }}
      pagination={{ current: page, pageSize: 20, showSizeChanger: false, onChange: setPage }}
      locale={{ emptyText: <Empty description={tasks.length ? t("scheduler.noMatchingTasks") : t("scheduler.noScheduledTasksYetEnableAn")}/> }}
      columns={[
        { title: t("scheduler.taskName"), width: 175, render: (_, row) => name(row) }, { title: t("scheduler.module"), width: 150, render: (_, row) => owner(row) },
        { title: t("scheduler.schedule"), width: 140, render: (_, row) => <>{row.cron}<br/><Typography.Text type="secondary">{t("scheduler.timeoutDuration", { count: row.timeoutSeconds })}</Typography.Text></> },
        { title: t("scheduler.lastRun"), width: 125, render: (_, row) => <>{state(row.active?.status ?? row.last?.status)}<br/><TableDateTime value={row.last?.scheduledAt}/></> },
        { title: t("scheduler.nextRun"), width: 125, render: (_, row) => <TableDateTime value={row.next}/> },
        { title: t("scheduler.automaticScheduling"), width: 100, render: (_, row) => <Switch aria-label={t("common.fieldLabel", { group: row.title, field: t("scheduler.automaticScheduling") })} checked={row.enabled} disabled={!manage || change.isPending} onChange={() => confirm(row, "toggle")}/> },
        { title: t("common.actions"), fixed: "right", width: 155, render: (_, row) => <Space size={8} wrap>
          {run && <Button type="link" danger={!!row.active} disabled={change.isPending || row.active?.status === "cancelling"}
            onClick={() => confirm(row, row.active ? "stop" : "run")}>{row.active ? t("common.stop") : t("scheduler.run")}</Button>}
          {manage && <Button type="link" disabled={change.isPending} onClick={() => { change.reset(); edit(row); }}>{t("common.settings")}</Button>}
          <Button type="link" onClick={() => tab(true, row.id)}>{t("scheduler.history")}</Button>
        </Space> },
      ]}/>}
    {editing && <Settings task={editing} close={() => { change.reset(); edit(undefined); }} pending={change.isPending} error={change.error}
      save={plan => change.mutate({ task: editing, plan })}/>}
  </div>;
}
