import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Space, Spin } from "antd";
import { useQueryClient, useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { WorkbenchModelQuota } from "@mothership/models/web";
import { expired, workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { ApiError, request as defaultRequest, type RequestApi } from "./api";
import type { WorkbenchReconnect } from "@mothership/dsh-integration/contracts";

/** Keeps workspace launch explicit, optionally completing a member's handoff after startup. */
export function Workbench({ organizationId, enterAfterStart = false, api = defaultRequest, reconnect = null }: {
  organizationId: string; enterAfterStart?: boolean; api?: RequestApi; reconnect?: WorkbenchReconnect | null;
}) {
  const base = `/api/organizations/${organizationId}/sandboxes`;
  const client = useQueryClient();
  const [target, setTarget] = useState<string>();
  const [denied, setDenied] = useState<ApiError>();
  const access = useRef(new AbortController());
  useEffect(() => () => access.current.abort(), []);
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
  });
  const command = useMutation({
    mutationFn: ({ id, signal }: { id: string; signal: AbortSignal }) => api<Workspace>(base + "/" + id + "/start", "POST", undefined, signal),
    onSuccess: (result, { signal }) => {
      if (signal.aborted) return;
      client.setQueryData(["mine", organizationId], result);
      return workspace.refetch();
    },
    onError: (error, { signal }) => { if (!signal.aborted && !rejectAccess(error)) { setTarget(undefined); setIssue(error.message); } },
  });
  const connect = useMutation({
    mutationFn: ({ id, signal }: { id: string; signal: AbortSignal }) => api<{ url: string }>(base + "/" + id + "/connect", "POST",
      reconnect?.workspaceId === id ? { returnTo: reconnect.returnTo } : undefined, signal),
    onError: (error, { id, signal }) => {
      if (signal.aborted || rejectAccess(error)) return;
      if (target === id && error instanceof ApiError && error.status === 425 && retries < 15) setWaiting(true);
      else { setTarget(undefined); setIssue(error.message); }
    },
  });
  function handoff(id: string) {
    const signal = access.current.signal;
    if (!signal.aborted) connect.mutate({ id, signal }, { onSuccess: ({ url }) => {
      const current = client.getQueryData<Workspace | null>(["mine", organizationId]);
      if (!signal.aborted && current?.id === id && current.state === "ready" && !current.operation && !current.retained && !expired(current))
        location.assign(url);
    } });
  }
  const item = denied ? null : workspace.data;
  useEffect(() => {
    if (!reconnect || reconnectAttempted.current || !workspace.isSuccess || denied) return;
    reconnectAttempted.current = true;
    if (item?.id !== reconnect.workspaceId) { setIssue("原工作台已不可访问，请返回工作区重新确认。"); return; }
    if (item.state === "ready" && !item.operation && !item.retained && !expired(item)) setTarget(item.id);
    else setIssue("工作台尚未就绪，请确认状态后重新进入。");
  }, [reconnect, workspace.isSuccess, item, denied]);
  /** Records the member's explicit request before starting or waiting for their workspace. */
  const enter = () => {
    if (!item || access.current.signal.aborted) return;
    setIssue(undefined);
    setRetries(0);
    setAttempted(new Set());
    if (item && !item.operation && !["ready", "starting"].includes(item.state)) {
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
    if (!item || item.id !== target || access.current.signal.aborted) { setTarget(undefined); return; }
    if (item.error || expired(item) || (item.operation && item.operation !== "start")) { setTarget(undefined); return; }
    if (item.operation || item.retained) return;
    if (["failed", "stopped", "expired"].includes(item.state)) { setTarget(undefined); return; }
    if (item.state !== "ready") return;
    const operation = item.id + ":" + item.state;
    if (attempted.has(operation)) return;
    handoff(item.id);
    setAttempted((previous) => new Set([...previous, operation]));
  }, [item, target, attempted, command, connect]);
  function content() {
    if (denied) return null;
    if (workspace.isPending || command.isPending || connect.isPending || waiting) return <Spin/>;
    if (!item) return workspace.error ? null : <Alert type="info" title="管理员尚未为你分配工作台"/>;
    if (item.operation && (item.operation !== "start" || item.error))
      return <Alert type={item.error ? "error" : "info"} title={workspaceStatus(item)} description={item.error}/>;
    if (expired(item)) return <Alert type="warning" title="工作台已到期，请联系管理员延长期限" description={item.error}/>;
    if (item.error && (item.state !== "failed" || !item.persistent || !item.poolId))
      return <Alert type="error" title={item.error}/>;
    const start = enterAfterStart ? enter : () => command.mutate({ id: item.id, signal: access.current.signal });
    if (item.retained && !item.operation) return <Button type="primary" onClick={start}>恢复工作台</Button>;
    if (item.state === "ready" && !item.operation)
      return <Button type="primary" onClick={enterAfterStart ? enter : () => { setIssue(undefined); handoff(item.id); }}>进入 DSH 工作台</Button>;
    if (item.operation === "start" || item.state === "starting") return <><Alert type="info" title="正在准备工作台"/>
      {enterAfterStart && !target && <Button type="primary" onClick={enter}>进入 DSH 工作台</Button>}</>;
    if (item.state === "stopping") return <Alert type="info" title="工作台正在停止"/>;
    return <Button type={enterAfterStart ? "primary" : "default"} onClick={start}>
      {item.state === "failed" ? "重试启动" : enterAfterStart ? "进入 DSH 工作台" : "启动工作台"}</Button>;
  }
  const warning = item?.error && !item.operation && (item.state === "failed" && item.persistent && item.poolId);
  return <div className="workbench-stack">
    <Card title="我的工作台" className="workbench"><Space orientation="vertical">
      {warning && <Alert type="warning" title={item?.error}/>}
      {(denied || issue || workspace.error) && <Alert type="error" title={denied?.message || issue || workspace.error?.message}/>}
      {content()}
    </Space></Card>
    <WorkbenchModelQuota api={api} extra={<Link to="/model-usage">查看我的用量</Link>}/>
  </div>;
}
