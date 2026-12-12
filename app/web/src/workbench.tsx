import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Space, Spin } from "antd";
import { usePermissions, ExportOutlined, PageHeader } from "@mothership/ui";
import { useQueryClient, useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { WorkbenchModelQuota } from "@mothership/models/web";
import { expired, workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { ApiError, request as defaultRequest, type RequestApi } from "./api";
import type { WorkbenchReconnect } from "@mothership/dsh-integration/contracts";
import { useWorkbenchCatalog } from "./local-workbench-api";
import { LocalWorkbenchList } from "./local-workbenches";
import { WorkbenchCard, type WorkbenchCardStatus } from "./workbench-card";
import type { SetupIntent } from "./local-workbench-setup";
import { useCloudDshUpdate } from "./cloud-dsh-update";

function cloudCardStatus(item: Workspace | null | undefined, loading: boolean, unavailable: boolean): WorkbenchCardStatus {
  if (loading) return { tone: "info", label: "正在加载", detail: "正在获取云端工作台状态。" };
  if (unavailable) return { tone: "warning", label: "状态不可用", detail: "暂时无法获取云端工作台状态。" };
  if (!item) return { label: "未分配", detail: "管理员尚未为你分配云端工作台。" };
  if (expired(item)) return { tone: "warning", label: "已到期", detail: "请联系管理员延长期限。" };
  if (item.operation && (item.operation !== "start" || item.error))
    return { tone: item.error ? "error" : "info", label: workspaceStatus(item), detail: item.error ?? "正在更新工作台状态。" };
  if (item.operation === "start" || item.state === "starting")
    return { tone: "info", label: "正在准备", detail: "正在准备工作台。" };
  if (item.state === "stopping") return { tone: "info", label: "正在停止", detail: "工作台正在停止。" };
  if (item.retained) return { label: "已保留", detail: "计算资源已释放，数据仍保留。" };
  if (item.state === "failed") return { tone: "error", label: "启动失败", detail: item.error ?? "上次启动失败，可再次尝试。" };
  if (item.error) return { tone: "error", label: "工作台异常", detail: item.error };
  if (item.state === "ready") return { tone: "success", label: "可打开", detail: "由组织分配，已准备就绪。" };
  return { label: workspaceStatus(item), detail: "启动后可进入工作台。" };
}

/** Keeps workspace launch explicit, optionally completing a member's handoff after startup. */
export function Workbench({ organizationId, enterAfterStart = false, api = defaultRequest, reconnect = null }: {
  organizationId: string; enterAfterStart?: boolean; api?: RequestApi; reconnect?: WorkbenchReconnect | null;
}) {
  const base = `/api/organizations/${organizationId}/sandboxes`;
  const localBase = `/api/organizations/${organizationId}/workbenches`;
  const permissions = usePermissions();
  const canRead = !!permissions["workspace.read"];
  const canOpen = !!permissions["workspace.open"];
  const canStart = !!permissions["workspace.start"];
  const canManageLocal = !!permissions["workbench.manage"];
  const catalog = useWorkbenchCatalog(localBase, api, canManageLocal);
  const [setup, setSetup] = useState<SetupIntent>();
  const localReconnect = reconnect?.originId ? reconnect : undefined;
  const membershipRequired = catalog.error instanceof ApiError && catalog.error.status === 403 && catalog.error.code === "ACCESS_REVOKED";
  useEffect(() => { if (membershipRequired) setSetup(undefined); }, [membershipRequired]);
  const localEnabled = canManageLocal && !!catalog.data && !(catalog.error instanceof ApiError && [401, 403].includes(catalog.error.status));
  const noCloudAssignment = localEnabled && !catalog.data?.items.some(entry => entry.source === "cloud");
  const client = useQueryClient();
  const [target, setTarget] = useState<string>();
  const [denied, setDenied] = useState<ApiError>();
  const access = useRef(new AbortController());
  const launchTab = useRef<Window | null>(null);
  function closeLaunchTab() {
    launchTab.current?.close();
    launchTab.current = null;
  }
  useEffect(() => () => { access.current.abort(); closeLaunchTab(); }, []);
  const [attempted, setAttempted] = useState<Set<string>>(new Set());
  const [issue, setIssue] = useState<string>();
  const [retries, setRetries] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const reconnectAttempted = useRef(false);
  /** A denied response invalidates all handoffs started under the previous membership. */
  function rejectAccess(error: unknown, fromMine = false) {
    if (!(error instanceof ApiError) || ![401, 403, 404].includes(error.status)) return false;
    if (!access.current.signal.aborted) {
      access.current.abort();
      closeLaunchTab();
      setDenied(error);
      setTarget(undefined);
      setWaiting(false);
      setAttempted(new Set());
      setRetries(0);
      setIssue(undefined);
      if (!fromMine) void client.cancelQueries({ queryKey: ["mine", organizationId], exact: true }, { revert: false });
      client.setQueryData(["mine", organizationId], null);
      void client.invalidateQueries({ queryKey: ["organizations"] });
      if (error.status === 401) void client.resetQueries({ queryKey: ["me"], exact: true });
    }
    return true;
  }
  const workspace = useQuery({
    enabled: canRead,
    queryKey: ["mine", organizationId],
    queryFn: async ({ signal }) => {
      try {
        const result = await api<Workspace | null>(base + "/mine", "GET", undefined, signal);
        if (!signal.aborted) {
          if (access.current.signal.aborted) access.current = new AbortController();
          setDenied(undefined);
        }
        return result;
      } catch (error) {
        if (!signal.aborted) rejectAccess(error, true);
        throw error;
      }
    },
    refetchInterval: (query) => query.state.data?.operation || query.state.data?.state === "starting" ? 2500 : 10000,
    refetchIntervalInBackground: !!target,
  });
  const command = useMutation({
    mutationFn: ({ id, signal }: { id: string; signal: AbortSignal }) => api<Workspace>(base + "/" + id + "/start", "POST", undefined, signal),
    onSuccess: (result, { signal }) => {
      if (signal.aborted) return;
      client.setQueryData(["mine", organizationId], result);
      return workspace.refetch();
    },
    onError: (error, { signal }) => { if (!signal.aborted && !rejectAccess(error)) { closeLaunchTab(); setTarget(undefined); setIssue(error.message); } },
  });
  const connect = useMutation({
    mutationFn: ({ id, signal }: { id: string; signal: AbortSignal }) => api<{ url: string }>(base + "/" + id + "/connect", "POST",
      reconnect?.workspaceId === id ? { returnTo: reconnect.returnTo } : undefined, signal),
    onError: (error, { id, signal }) => {
      if (signal.aborted || rejectAccess(error)) return;
      if (target === id && error instanceof ApiError && error.status === 425 && retries < 15) setWaiting(true);
      else { closeLaunchTab(); setTarget(undefined); setIssue(error.message); }
    },
  });
  function handoff(id: string) {
    const signal = access.current.signal;
    if (!signal.aborted) connect.mutate({ id, signal }, { onSuccess: ({ url }) => {
      const current = client.getQueryData<Workspace | null>(["mine", organizationId]);
      if (signal.aborted || current?.id !== id || current.state !== "ready" || current.operation || current.retained || expired(current)) {
        closeLaunchTab();
      } else if (launchTab.current) {
        if (!launchTab.current.closed) launchTab.current.location.replace(url);
        launchTab.current = null;
      } else if (reconnect) {
        location.replace(url);
      }
      setTarget(undefined);
    } });
  }
  const item = !canRead || denied || membershipRequired ? null : workspace.data;
  const update = useCloudDshUpdate(api, canOpen && item?.state === "ready" && !item.operation && !item.retained && !item.error && !expired(item)
    ? base + "/" + item.id + "/dsh-update" : undefined, item?.updatedAt);
  useEffect(() => {
    if (!canOpen || !reconnect || localReconnect || membershipRequired || reconnectAttempted.current || !workspace.isSuccess || denied) return;
    reconnectAttempted.current = true;
    if (item?.id !== reconnect.workspaceId) { setIssue("原工作台已不可访问，请返回工作区重新确认。"); return; }
    if (item.state === "ready" && !item.operation && !item.retained && !expired(item)) setTarget(item.id);
    else setIssue("工作台尚未就绪，请确认状态后重新进入。");
  }, [reconnect, localReconnect, membershipRequired, workspace.isSuccess, item, denied]);
  /** Records the member's explicit request before starting or waiting for their workspace. */
  const enter = () => {
    if (!item || access.current.signal.aborted) return;
    if (launchTab.current && !launchTab.current.closed) { launchTab.current.focus(); return; }
    // Reserve the tab during the click. Waiting for startup or a handoff ticket consumes browser user activation.
    const tab = window.open("about:blank", "_blank");
    if (!tab) { setIssue("浏览器已拦截新标签页，请允许弹出窗口后重试。"); return; }
    tab.opener = null;
    tab.document.title = "正在打开 DSH 工作台";
    tab.document.body.textContent = "正在连接 DSH 工作台…";
    launchTab.current = tab;
    setIssue(undefined);
    setRetries(0);
    setAttempted(new Set());
    if (!item.operation && !["ready", "starting"].includes(item.state)) {
      // Begin the handoff only after the start result replaces the old stopped/retained row.
      setTarget(undefined);
      const signal = access.current.signal;
      command.mutate({ id: item.id, signal }, { onSuccess: () => { if (!signal.aborted) setTarget(item.id); } });
    } else setTarget(item.id);
  };
  useEffect(() => {
    if (!waiting || !item) return;
    const timer = setTimeout(() => {
      setWaiting(false);
      setRetries((value) => value + 1);
      setAttempted((previous) => new Set([...previous].filter((key) => key !== item.id + ":ready")));
    }, 2000);
    return () => clearTimeout(timer);
  }, [waiting, item]);
  useEffect(() => {
    if (!target || command.isPending) return;
    if (!item || item.id !== target || access.current.signal.aborted || item.error || expired(item) ||
        (item.operation && item.operation !== "start") || ["failed", "stopped", "expired"].includes(item.state) && !item.operation) {
      closeLaunchTab(); setTarget(undefined); return;
    }
    if (item.operation || item.retained) return;
    if (item.state !== "ready") return;
    const operation = item.id + ":" + item.state;
    if (attempted.has(operation)) return;
    handoff(item.id);
    setAttempted((previous) => new Set([...previous, operation]));
  }, [item, target, attempted, command, connect]);
  function content() {
    if (membershipRequired) return <Alert type="warning" title="需要组织成员身份"
      description="请切换到已加入的组织，或联系组织管理员开通或恢复成员资格。"/>;
    if (denied) return null;
    if (workspace.isPending || command.isPending || connect.isPending || waiting) return <Spin/>;
    if (!item) return localEnabled || workspace.error ? null : <Alert type="info" title="管理员尚未为你分配工作台"/>;
    if (item.operation && (item.operation !== "start" || item.error))
      return localEnabled ? null : <Alert type={item.error ? "error" : "info"} title={workspaceStatus(item)} description={item.error}/>;
    if (expired(item)) return localEnabled && !item.error ? null : <Alert type="warning" title="工作台已到期，请联系管理员延长期限" description={item.error}/>;
    if (item.error && (item.state !== "failed" || !item.persistent || !item.poolId))
      return localEnabled ? null : <Alert type="error" title={item.error}/>;
    const start = enterAfterStart ? enter : () => command.mutate({ id: item.id, signal: access.current.signal });
    if (item.retained && !item.operation) return canStart && <Button type="primary" onClick={start}>恢复工作台</Button>;
    if (item.state === "ready" && !item.operation) {
      if (!canOpen) return null;
      if (update.failed) return update.canRecover
        ? <Button type="primary" onClick={update.recover} loading={update.pending}>重新检查并启动</Button>
        : null;
      const open = <Button type="primary" disabled={update.starting || update.restarting} icon={localEnabled ? undefined : <ExportOutlined aria-hidden="true"/>}
        iconPlacement="end" onClick={enter}>打开 DSH 工作台</Button>;
      if (!update.hasUpdate) return open;
      const apply = <Button disabled={update.pending} onClick={update.confirm}>更新并重启</Button>;
      return localEnabled ? <>{open}{apply}</> : <Space wrap size={10}>{open}{apply}</Space>;
    }
    if (item.operation === "start" || item.state === "starting") return <>{!localEnabled && <Alert type="info" title="正在准备工作台"/>}
      {enterAfterStart && !target && <Button type="primary" icon={localEnabled ? undefined : <ExportOutlined aria-hidden="true"/>} iconPlacement="end" onClick={enter}>打开 DSH 工作台</Button>}</>;
    if (item.state === "stopping") return localEnabled ? null : <Alert type="info" title="工作台正在停止"/>;
    return canStart && <Button type={enterAfterStart ? "primary" : "default"} onClick={start}>
      {item.state === "failed" ? "重试启动" : enterAfterStart ? "打开 DSH 工作台" : "启动工作台"}</Button>;
  }
  const warning = item?.error && !item.operation && (item.state === "failed" && item.persistent && item.poolId);
  const assignmentAbsent = noCloudAssignment && denied?.status === 404;
  const feedback = <>
    {warning && !localEnabled && <Alert type="warning" title={item?.error}/>}
    {!membershipRequired && !(assignmentAbsent && !issue) && (denied || issue || workspace.error) &&
      <Alert type="error" title={denied?.message || issue || workspace.error?.message}/>}
    {update.feedback}
  </>;
  const cloudStatus: WorkbenchCardStatus = update.failed
    ? { tone: "error", label: "启动失败", detail: "" }
    : update.starting || update.restarting ? { tone: "info", label: update.restarting ? "正在重启" : "正在准备", detail: "" }
      : cloudCardStatus(item, workspace.isPending, !assignmentAbsent && !!(denied || workspace.error));
  return <div className="workbench-stack">
    {localEnabled && <PageHeader title="我的工作台" extra={<Button type="primary"
      onClick={() => setSetup({ kind: "create" })}>连接本地 DSH</Button>}/>}
    {!canRead && !canManageLocal && <Alert type="info" title="当前角色没有工作台访问权限"/>}
    <div className="workbench-grid">
      {canRead && (localEnabled ? <WorkbenchCard source="cloud" name="云端工作台"
        status={cloudStatus}
        actions={content()}>{feedback}</WorkbenchCard>
        : <Card title="我的工作台" className="workbench"><Space orientation="vertical">{feedback}{content()}</Space></Card>)}
      {canManageLocal && !membershipRequired && (localEnabled || catalog.error || localReconnect) && <LocalWorkbenchList base={localBase} api={api} catalog={catalog}
        intent={setup} setIntent={setSetup} reconnect={localReconnect}/>}
    </div>
    <WorkbenchModelQuota api={api} extra={<Link to="/model-usage">查看我的用量</Link>}/>
    {update.dialog}
  </div>;
}
