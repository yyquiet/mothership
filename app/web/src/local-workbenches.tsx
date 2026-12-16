import { useEffect, useRef, useState } from "react";
import { Alert, Button, Collapse, Descriptions, Modal, Space, Tooltip, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { WorkDrawer } from "@mothership/ui";
import type { WorkbenchReconnect } from "@mothership/dsh-integration/contracts";
import type { LocalWorkbench, WorkbenchOperation } from "@mothership/workbenches/contracts";
import { ApiError, type RequestApi } from "./api";
import { localOperation, refreshForLocalRetry, unconfirmed, waitForLocalHandoff } from "./local-handoff";
import { useDshUpdate } from "./dsh-update";
import { localWorkbenchCommand } from "./local-workbench-command";
import { LocalWorkbenchSetup, osNames, WorkbenchCommandText, type SetupIntent } from "./local-workbench-setup";
import { WorkbenchCard, type WorkbenchCardStatus } from "./workbench-card";

import { catalogKey, newWorkbenchRequestId, postWorkbench, retryable, type Catalog, type useWorkbenchCatalog } from "./local-workbench-api";

const relayHint = <>电脑和手机都能用。<br />文件和终端数据由平台中转。</>;
const localOpenHint = <>仅限运行此工作台的电脑。<br />文件和终端数据在本机传输，<br />更省带宽，但仍需联网。</>;

function readableStatus(item: LocalWorkbench): WorkbenchCardStatus {
  if (item.connectionState === "pending") return item.pairing?.status === "expired"
    ? { tone: "warning", label: "配对码过期", detail: "请从本卡片刷新命令" }
    : { tone: "warning", label: "待配对", detail: "等待本机启动器连接" };
  if (item.connectionState === "offline") return { label: "设备离线", detail: "需在原电脑恢复连接" };
  if (item.dshState === "ready") return { tone: "success", label: "可打开", detail: "设备连接正常" };
  if (item.dshState === "failed") return { tone: "error", label: "DSH 异常", detail: "设备在线，DSH 进程异常" };
  return { tone: "info", label: "正在准备", detail: "正在检查 DSH 就绪状态" };
}

const running = (operation: WorkbenchOperation | undefined) => operation?.status === "queued" || operation?.status === "dispatched";

const launcherRoots = {
  macos: "~/Library/Application Support/Mothership/LocalWorkbenches",
  linux: "~/.local/share/mothership/local-workbenches",
  windows: "%LOCALAPPDATA%\\Mothership\\LocalWorkbenches",
};

/** Describes the maintenance steps that run on the bound device. */
function LocalWorkbenchRunGuide({ item }: { item: LocalWorkbench }) {
  const shell = item.targetOS === "windows" ? "PowerShell" : "终端";
  const device = { platform: location.origin, workbench: item.id, os: item.targetOS };
  let stop: string;
  let resume: string;
  try {
    stop = localWorkbenchCommand({ ...device, action: "stop" });
    resume = localWorkbenchCommand({ ...device, action: "resume" });
  } catch (error) {
    return <Alert type="error" title={(error as Error).message}/>;
  }
  return <div>
    <Typography.Title level={5}>停止与重启</Typography.Title>
    <Typography.Paragraph type="secondary">普通重启可在 DSH 左下角点击用户名，选择「重启 DSH」。停止或重启会中断正在运行的任务，本机文件、会话记录和设备绑定会保留。</Typography.Paragraph>
    <Collapse size="small" items={[
      { key: "commands", label: "停止和启动命令", children: <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>停止工作台</Typography.Text>
          <Typography.Paragraph type="secondary">在原电脑打开 {shell}，粘贴并执行停止命令。</Typography.Paragraph>
          <WorkbenchCommandText command={stop} label="停止命令" copyLabel="复制停止命令"/>
        </div>
        <div>
          <Typography.Text strong>重新启动并加载新版</Typography.Text>
          <Typography.Paragraph type="secondary">工作台停止后，在同一个 {shell} 执行启动命令。看到「已连接」后，回到「我的工作台」打开 DSH。</Typography.Paragraph>
          <WorkbenchCommandText command={resume} label="启动命令" copyLabel="复制启动命令"/>
        </div>
      </Space> },
      { key: "uninstall", label: "卸载本地 DSH", children: <>
        <Typography.Paragraph type="secondary">先在原电脑执行停止命令，然后用文件管理器打开本地安装目录。</Typography.Paragraph>
        <Typography.Paragraph code style={{ overflowWrap: "anywhere" }}>{launcherRoots[item.targetOS]}</Typography.Paragraph>
        {item.targetOS === "linux" && <Typography.Paragraph type="secondary">
          如果配置了 <Typography.Text code>XDG_DATA_HOME</Typography.Text>，目录位于该路径下的 <Typography.Text code>mothership/local-workbenches</Typography.Text>。
        </Typography.Paragraph>}
        <Typography.Paragraph type="secondary">如果设置过 <Typography.Text code>MOTHERSHIP_LOCAL_WORKBENCH_ROOT</Typography.Text>，请打开该变量指定的目录。</Typography.Paragraph>
        <Typography.Paragraph type="secondary">在 <Typography.Text code>instances</Typography.Text> 的平台子目录里找到与上方工作台 ID 一致的文件夹。先备份要保留的会话、配置和文件，再将该文件夹移到回收站。</Typography.Paragraph>
        <Typography.Paragraph type="secondary">如果要移除共用的启动器和随附的 Node，请先停止所有本地工作台并备份数据，再移除整个安装目录。要从平台上取消这台设备的访问，使用下方的「移除工作台登记」。</Typography.Paragraph>
      </> },
    ]}/>
  </div>;
}

/** Device actions and their in-flight requests are owned by the selected local row. */
function LocalCard({ item, base, api, onSetup, reconnect, refresh }: {
  item: LocalWorkbench; base: string; api: RequestApi; onSetup: (intent: SetupIntent) => void;
  reconnect?: WorkbenchReconnect; refresh: () => Promise<unknown>;
}) {
  const client = useQueryClient();
  const path = base + "/" + item.id;
  const [managing, setManaging] = useState(false);
  const [confirm, setConfirm] = useState<"remove" | "restart">();
  const [issue, setIssue] = useState<string>();
  const [opening, setOpening] = useState<"local" | "relay">();
  const [cancelled, setCancelled] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const pending = !!opening || submitting;
  const [operation, setOperation] = useState<WorkbenchOperation>();
  const access = useRef(new AbortController());
  const launch = useRef<Window | null>(null);
  const actionBusy = useRef(false);
  const reconnectOnce = useRef(false);
  const retryRestart = useRef<{ key: string; generation: number } | undefined>(undefined);
  useEffect(() => () => { access.current.abort(); launch.current?.close(); }, []);

  const status = useQuery({
    queryKey: ["workbench-operation", path, operation?.id],
    queryFn: ({ signal }) => api<WorkbenchOperation>(path + "/operations/" + operation!.id, "GET", undefined, signal),
    enabled: running(operation),
    refetchInterval: query => running(query.state.data ?? operation) ? 2000 : false,
  });
  const result = status.data ?? operation;
  const restarting = running(result);
  const allowed = new Set(item.allowedActions);
  const update = useDshUpdate(api, allowed.has("update") && !restarting ? path + "/dsh-update" : undefined,
    item.bindingGeneration, item.name);
  const busy = restarting || update.pending || update.progress || update.starting;
  const canRestart = allowed.has("restart") && !update.canRecover && update.dsh !== "ready";
  // A runtime transition can complete before the catalog's next heartbeat poll.
  useEffect(() => {
    if (update.dsh && update.dsh !== item.dshState) void refresh();
  }, [update.dsh, item.dshState, refresh]);

  const canOpen = allowed.has("open") && !update.failed;
  const canOpenLocal = canOpen && allowed.has("openLocal");
  const openDisabled = restarting || update.starting || update.restarting || update.pending;
  const localHint = item.localOpenUnavailable && {
    launcher: "如需在本机打开，请在原电脑按「管理」中的停止和启动命令升级启动器。",
    runtime: update.hasUpdate ? "如需在本机打开，请选择「更新并重启」升级运行包。" : "如需在本机打开，请联系管理员升级运行包。",
    unavailable: "本机入口暂不可用，请使用普通「打开」。",
  }[item.localOpenUnavailable];

  useEffect(() => {
    if (!canOpenLocal || openDisabled) setCancelled(false);
  }, [canOpenLocal, openDisabled]);

  async function openDevice(mode: "local" | "relay", target?: WorkbenchReconnect) {
    const signal = access.current.signal;
    if (signal.aborted || actionBusy.current) return;
    const direct = mode === "local";
    setCancelled(false);
    if (!canOpen || openDisabled || (direct && !canOpenLocal)) {
      if (target && !localHint) setIssue(!canOpen || openDisabled ? "原工作台尚未就绪。请确认设备状态后打开。"
        : "原工作台暂不支持在本机打开，请使用普通「打开」。");
      return;
    }
    if (!target) {
      const tab = window.open("about:blank", "_blank");
      if (!tab) { setIssue("浏览器已拦截新标签页，请允许弹出窗口后重试。"); return; }
      tab.opener = null;
      tab.document.title = "正在打开 DSH 工作台";
      tab.document.body.textContent = "正在连接 DSH 工作台…";
      launch.current = tab;
    }
    const tab = launch.current;
    actionBusy.current = true;
    setOpening(mode);
    setIssue(undefined);
    try {
      const original = target ? { returnTo: target.returnTo, expectedOriginId: target.originId } : undefined;
      const result = await api<{ url: string; operationId?: string }>(path + "/connect", "POST",
        direct ? { mode, expectedGeneration: item.bindingGeneration, ...original } : original,
        direct ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : signal);
      if (signal.aborted) return;
      const latest = client.getQueryData<Catalog>(catalogKey(base))?.find(row => row.id === item.id && row.source === "local");
      if (latest?.source !== "local" || latest.bindingGeneration !== item.bindingGeneration ||
          !latest.allowedActions.includes(direct ? "openLocal" : "open")) {
        setIssue("工作台状态已变化。请确认当前设备后重新打开。");
        return;
      }
      const operation = direct ? localOperation(result, target?.originId) : undefined;
      if (target) location.replace(result.url);
      else if (tab && !tab.closed) {
        tab.location.replace(result.url);
        launch.current = null;
        if (operation) {
          const status = await waitForLocalHandoff(api, path, operation, signal);
          if (!signal.aborted && status === "cancelled") {
            // Refresh before suggesting relay. The device might have gone offline while the browser navigated.
            const refreshed = await refreshForLocalRetry(refresh);
            if (signal.aborted) return;
            if (!refreshed || client.getQueryState(catalogKey(base))?.status === "error") setIssue(unconfirmed);
            else setCancelled(true);
          }
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof ApiError && error.code === "GENERATION_CHANGED") setIssue("原设备已重新绑定。请确认当前设备后从卡片打开。");
        else if (error instanceof ApiError && error.status === 401) setIssue("登录已过期，请重新登录。");
        else if (direct && (error instanceof TypeError || error instanceof DOMException)) setIssue(unconfirmed);
        else setIssue((error as Error).message);
        void refresh();
      }
    } finally {
      if (launch.current === tab) { tab?.close(); launch.current = null; }
      actionBusy.current = false;
      if (!signal.aborted) setOpening(undefined);
    }
  }

  useEffect(() => {
    if (reconnect?.originId && !reconnectOnce.current) {
      reconnectOnce.current = true;
      void openDevice(reconnect.mode ?? "relay", reconnect);
    }
  }, [reconnect]);

  async function submitAction() {
    if (!confirm || actionBusy.current || (confirm === "restart" && (!canRestart || busy))) return;
    actionBusy.current = true;
    const signal = access.current.signal;
    setSubmitting(true);
    setCancelled(false);
    setIssue(undefined);
    try {
      if (confirm === "remove") await api(path, "DELETE", undefined, signal);
      else {
        const generation = item.bindingGeneration;
        const previous = retryRestart.current;
        const key = previous?.generation === generation ? previous.key : newWorkbenchRequestId();
        retryRestart.current = { key, generation };
        const next = await postWorkbench<WorkbenchOperation>(api, path + "/restart", { expectedGeneration: generation }, key, signal);
        retryRestart.current = undefined;
        if (!signal.aborted) setOperation(next);
      }
      if (!signal.aborted) {
        if (confirm === "remove") setManaging(false);
        setConfirm(undefined);
        void refresh();
      }
    } catch (error) {
      if (!retryable(error)) retryRestart.current = undefined;
      if (!signal.aborted) { setConfirm(undefined); setIssue((error as Error).message); void refresh(); }
    } finally {
      actionBusy.current = false;
      if (!signal.aborted) setSubmitting(false);
    }
  }

  const cardStatus: WorkbenchCardStatus = update.restarting || restarting
    ? { tone: "info", label: "正在重启", detail: "等待 DSH 就绪" }
    : readableStatus({ ...item, dshState: update.dsh ?? item.dshState });
  const lastSeen = item.lastSeenAt && item.connectionState === "offline"
    ? " · 上次在线 " + new Date(item.lastSeenAt).toLocaleString("zh-CN") : "";
  return <>
    <WorkbenchCard source="local" name={item.name} status={{ ...cardStatus,
      detail: `${osNames[item.targetOS]} · ${cardStatus.detail}${lastSeen}` }} actions={<>
      {canOpen && <Tooltip title={relayHint} trigger={["hover", "focus"]}>
        <Button type="primary" className={canOpenLocal ? "workbench-open" : undefined} disabled={openDisabled || pending} loading={opening === "relay"}
          onClick={() => void openDevice("relay")}>{canOpenLocal ? "打开" : "打开 DSH 工作台"}</Button>
      </Tooltip>}
      {canOpenLocal && <Tooltip title={localOpenHint} trigger={["hover", "focus"]}>
        <Button className="workbench-open" disabled={openDisabled || pending} loading={opening === "local"}
          onClick={() => void openDevice("local")}>在本机打开</Button>
      </Tooltip>}
      {update.hasUpdate && <Button disabled={pending || update.pending} onClick={update.confirm}>更新并重启</Button>}
      {update.canRecover && <Button type="primary" disabled={pending} loading={update.pending}
        onClick={() => { setOperation(undefined); setIssue(undefined); update.recover(); }}>重新检查并启动</Button>}
      {allowed.has("pair") && <Button disabled={pending} onClick={() => onSetup({ kind: "pair", item })}>
        {item.pairing?.status === "expired" ? "刷新连接命令" : "查看连接命令"}</Button>}
      {allowed.has("resume") && <Button disabled={pending} onClick={() => onSetup({ kind: "resume", item })}>原机恢复</Button>}
      {canRestart && <Button disabled={pending || busy} onClick={() => setConfirm("restart")}>重启 DSH</Button>}
      <Button type="link" disabled={pending} aria-label={`管理「${item.name}」`} onClick={() => {
        setIssue(undefined);
        setCancelled(false);
        setManaging(true);
      }}>管理</Button>
    </>}>
      {update.feedback}
      {canOpen && !canOpenLocal && localHint && <Typography.Text type="secondary">{localHint}</Typography.Text>}
      {cancelled && canOpenLocal && !openDisabled && <Alert type="warning"
        title="该实例可能不在当前电脑，无法使用「在本机打开」，请使用普通「打开」。"
        description={<Space size={8}>
          <Tooltip title={relayHint} trigger={["hover", "focus"]}>
            <Button type="primary" size="small" autoInsertSpace={false} onClick={() => void openDevice("relay")}>打开</Button>
          </Tooltip>
          <Button size="small" autoInsertSpace={false} onClick={() => setCancelled(false)}>关闭</Button>
        </Space>}/>}
      {issue && !managing && <Alert type="error" title={issue}/>}
      {restarting && <Alert type="info" title="正在重启 DSH"/>}
      {result?.status === "expired" && <Alert type="warning" title="尚未确认重启结果，请查看设备当前状态。"/>}
      {result?.status === "failed" && <Alert type="error" title="DSH 重启失败，请在原机检查启动日志。"/>}
      {status.error && <Alert type="warning" title="暂时无法读取重启结果" action={
        <Button size="small" onClick={() => void status.refetch()}>重试</Button>}/>}
    </WorkbenchCard>
    {update.dialog}
    {managing && <WorkDrawer open title="管理本地工作台" submitting={pending} navigationConfirming={confirm === "remove"}
      onClose={() => setManaging(false)} footer={close => <Button disabled={pending} onClick={close}>返回工作台</Button>}>
      <Space orientation="vertical" size="large" style={{ width: "100%" }}>
        <div>
          <Typography.Title level={4}>{item.name}</Typography.Title>
          <Typography.Text type="secondary">{osNames[item.targetOS]} · {cardStatus.label}</Typography.Text>
        </div>
        <Descriptions size="small" column={1} items={[{ key: "id", label: "工作台 ID",
          children: <Typography.Text style={{ overflowWrap: "anywhere" }}>{item.id}</Typography.Text> }]}/>
        {issue && <Alert type="error" title={issue}/>}
        {item.bindingGeneration > 0 && <LocalWorkbenchRunGuide key={item.bindingGeneration} item={item}/>}
        {allowed.has("rebind") && <div>
          <Typography.Title level={5}>更换电脑</Typography.Title>
          <Typography.Paragraph type="secondary">从新电脑接管这张卡片，已有数据需自行迁移。</Typography.Paragraph>
          <Button disabled={pending} onClick={() => {
            setManaging(false);
            onSetup({ kind: "rebind", item });
          }}>换机重新绑定</Button>
        </div>}
        {allowed.has("remove") && <div>
          <Typography.Title level={5}>移除登记</Typography.Title>
          <Typography.Paragraph type="secondary">解除平台访问，本机文件及会话保留。</Typography.Paragraph>
          <Button danger disabled={pending} onClick={() => setConfirm("remove")}>移除工作台登记</Button>
        </div>}
      </Space>
    </WorkDrawer>}
    {confirm && <Modal open title={confirm === "remove" ? `移除「${item.name}」的登记？` : `重启「${item.name}」的 DSH？`}
      okText={confirm === "remove" ? "移除登记" : "重启 DSH"} cancelText="取消" confirmLoading={pending}
      okButtonProps={{ danger: true, disabled: confirm === "restart" && (!canRestart || busy) }}
      closable={!pending} keyboard={!pending} mask={{ closable: !pending }}
      onOk={() => void submitAction()} onCancel={() => { if (!pending) setConfirm(undefined); }}>
      {confirm === "remove" ? "移除后，该设备和已打开的页面将失去平台访问权。本机项目文件和会话会保留。" : "重启会中断这台设备的 DSH 会话和正在运行的任务。"}
    </Modal>}
  </>;
}

/** Keeps setup secrets in the mounted drawer and displays independent status for each local device. */
export function LocalWorkbenchList({ api, base, catalog, intent, setIntent, reconnect }: {
  api: RequestApi; base: string; catalog: ReturnType<typeof useWorkbenchCatalog>;
  intent: SetupIntent | undefined; setIntent: (intent: SetupIntent | undefined) => void;
  reconnect?: WorkbenchReconnect;
}) {
  const client = useQueryClient();
  const unauthorized = catalog.error instanceof ApiError && [401, 403].includes(catalog.error.status);
  const items = unauthorized ? [] : (catalog.data ?? []).filter(row => row.source === "local");
  useEffect(() => { if (unauthorized) setIntent(undefined); }, [unauthorized]);
  const refresh = catalog.refetch;
  async function saveItem(workbench: LocalWorkbench) {
    await client.cancelQueries({ queryKey: catalogKey(base), exact: true });
    client.setQueryData<Catalog>(catalogKey(base), old => {
      const rows = old ?? [];
      return rows.some(row => row.id === workbench.id)
        ? rows.map(row => row.id === workbench.id ? workbench : row) : [...rows, workbench];
    });
    void refresh();
  }
  return <>
    {catalog.error && <Alert type="error" title={catalog.error.message} action={retryable(catalog.error) ?
      <Button size="small" aria-label="重试加载本地工作台" onClick={() => void refresh()}>重试</Button> : undefined}/>}
    {reconnect && !unauthorized && !catalog.isPending && !items.some(item => item.id === reconnect.workspaceId) &&
      <Alert type="error" title="原工作台已不可访问，请返回工作区重新确认。"/>}
    {items.map(item => <LocalCard key={item.id + ":" + item.bindingGeneration} item={item} api={api} base={base} onSetup={setIntent}
      reconnect={item.id === reconnect?.workspaceId ? reconnect : undefined} refresh={refresh}/>)}
    {intent && !unauthorized && <LocalWorkbenchSetup key={intent.kind + (intent.kind === "create" ? "" : intent.item.id)}
      intent={intent} items={items} api={api} base={base} onSave={saveItem} onClose={() => setIntent(undefined)}/>}
  </>;
}
