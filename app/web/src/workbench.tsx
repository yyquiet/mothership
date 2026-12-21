import { failureMessage, translate, useIssue, useT } from "@mothership/ui/i18n";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Space, Spin } from "antd";
import { FailureText, usePermissions, ExportOutlined, PageHeader } from "@mothership/ui";
import { useQueryClient, useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { WorkbenchModelQuota } from "@mothership/models/web";
import { expired, workspaceFailure, workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { ApiError, request as defaultRequest, type RequestApi } from "./api";
import type { WorkbenchReconnect } from "@mothership/dsh-integration/contracts";
import { useWorkbenchCatalog } from "./local-workbench-api";
import { RecentExports } from "./recent-exports";
import { LocalWorkbenchList } from "./local-workbenches";
import { localizedHandoff, openWorkbenchTab, WorkbenchCard, type WorkbenchCardStatus } from "./workbench-card";
import type { SetupIntent } from "./local-workbench-setup";
import { useDshUpdate } from "./dsh-update";

function cloudCardStatus(item: Workspace | null | undefined, loading: boolean, unavailable: boolean): WorkbenchCardStatus {
  if (loading) return { tone: "info", label: translate("console.loading"), detail: translate("console.checkingCloudWorkspaceStatus") };
  if (unavailable) return { tone: "warning", label: translate("console.statusUnavailable"), detail: translate("console.couldNotGetCloudWorkspaceStatus") };
  if (!item) return { label: translate("common.unassigned"), detail: translate("console.anAdministratorHasNotAssignedYou") };
  if (expired(item)) return { tone: "warning", label: translate("common.expired"), detail: translate("console.contactAnAdministratorToExtendAccess") };
  if (item.operation && (item.operation !== "start" || item.error))
    return { tone: item.error ? "error" : "info", label: workspaceStatus(item), detail: item.error ? failureMessage(workspaceFailure(item)) : translate("console.updatingWorkspaceStatus") };
  if (item.operation === "start" || item.state === "starting")
    return { tone: "info", label: translate("console.preparing"), detail: translate("console.preparingWorkspace") };
  if (item.state === "stopping") return { tone: "info", label: translate("common.stopping"), detail: translate("console.workspaceIsStopping") };
  if (item.retained) return { label: translate("common.retained"), detail: translate("console.computeReleasedDataRetained") };
  if (item.state === "failed") return { tone: "error", label: translate("common.startupFailed"), detail: item.error ? failureMessage(workspaceFailure(item)) : translate("console.lastStartupFailedYouCanRetry") };
  if (item.error) return { tone: "error", label: translate("console.workspaceError"), detail: failureMessage(workspaceFailure(item)) };
  if (item.state === "ready") return { tone: "success", label: translate("console.ready"), detail: translate("console.assignedByYourOrganizationAndReady") };
  return { label: workspaceStatus(item), detail: translate("console.startTheWorkspaceToEnter") };
}

/** Keeps workspace launch explicit, optionally completing a member's handoff after startup. */
export function Workbench({ organizationId, enterAfterStart = false, api = defaultRequest, reconnect = null }: {
  organizationId: string; enterAfterStart?: boolean; api?: RequestApi; reconnect?: WorkbenchReconnect | null;
}) {
  const t = useT();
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
  const noCloudAssignment = localEnabled && !catalog.data?.some(entry => entry.source === "cloud");
  const client = useQueryClient();
  const [target, setTarget] = useState<string>();
  const [denied, setDenied] = useState<ApiError>();
  const access = useRef(new AbortController());
  const launch = useRef<ReturnType<typeof openWorkbenchTab>>(null);
  function closeLaunchTab() {
    launch.current?.tab.close();
    launch.current = null;
  }
  useEffect(() => () => { access.current.abort(); closeLaunchTab(); }, []);
  const [attempted, setAttempted] = useState<Set<string>>(new Set());
  const [issue, setIssue] = useIssue();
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
    onError: (error, { signal }) => { if (!signal.aborted && !rejectAccess(error)) { closeLaunchTab(); setTarget(undefined); setIssue(error); } },
  });
  const connect = useMutation({
    mutationFn: ({ id, signal }: { id: string; signal: AbortSignal }) => api<{ url: string }>(base + "/" + id + "/connect", "POST",
      reconnect?.workspaceId === id ? { returnTo: reconnect.returnTo } : undefined, signal),
    onError: (error, { id, signal }) => {
      if (signal.aborted || rejectAccess(error)) return;
      if (target === id && error instanceof ApiError && error.status === 425 && retries < 15) setWaiting(true);
      else { closeLaunchTab(); setTarget(undefined); setIssue(error); }
    },
  });
  function handoff(id: string) {
    const signal = access.current.signal;
    if (!signal.aborted) connect.mutate({ id, signal }, { onSuccess: ({ url }) => {
      const current = client.getQueryData<Workspace | null>(["mine", organizationId]);
      if (signal.aborted || current?.id !== id || current.state !== "ready" || current.operation || current.retained || expired(current)) {
        closeLaunchTab();
      } else if (launch.current) {
        if (!launch.current.tab.closed) launch.current.tab.location.replace(localizedHandoff(url, launch.current));
        launch.current = null;
      } else if (reconnect) {
        location.replace(localizedHandoff(url));
      }
      setTarget(undefined);
    } });
  }
  const item = !canRead || denied || membershipRequired ? null : workspace.data;
  const update = useDshUpdate(api, canOpen && item?.state === "ready" && !item.operation && !item.retained && !item.error && !expired(item)
    ? base + "/" + item.id + "/dsh-update" : undefined, item?.updatedAt);
  useEffect(() => {
    if (!canOpen || !reconnect || localReconnect || membershipRequired || reconnectAttempted.current || !workspace.isSuccess || denied) return;
    reconnectAttempted.current = true;
    if (item?.id !== reconnect.workspaceId) { setIssue("console.workspaceNoLongerAccessibleReturnTo"); return; }
    if (item.state === "ready" && !item.operation && !item.retained && !expired(item)) setTarget(item.id);
    else setIssue("console.workspaceNotReadyCheckStatusAnd");
  }, [reconnect, localReconnect, membershipRequired, workspace.isSuccess, item, denied]);
  /** Records the member's explicit request before starting or waiting for their workspace. */
  const enter = () => {
    if (!item || access.current.signal.aborted) return;
    if (launch.current && !launch.current.tab.closed) { launch.current.tab.focus(); return; }
    launch.current = openWorkbenchTab();
    if (!launch.current) { setIssue("console.popUpBlockedAllowPopUps"); return; }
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
    if (membershipRequired) return <Alert type="warning" title={t("console.membershipRequired")}
      description={t("console.switchToAnOrganizationYouBelong2")}/>;
    if (denied) return null;
    if (workspace.isPending || command.isPending || connect.isPending || waiting) return <Spin/>;
    if (!item) return localEnabled || workspace.error ? null : <Alert type="info" title={t("console.noWorkspaceAssignedYet")}/>;
    if (item.operation && (item.operation !== "start" || item.error))
      return localEnabled ? null : <Alert type={item.error ? "error" : "info"} title={workspaceStatus(item)} description={item.error && <FailureText failure={workspaceFailure(item)}/>}/>;
    if (expired(item)) return localEnabled && !item.error ? null : <Alert type="warning" title={t("console.workspaceExpiredContactAnAdministratorTo")} description={item.error && <FailureText failure={workspaceFailure(item)}/>}/>;
    if (item.error && (item.state !== "failed" || !item.persistent || !item.poolId))
      return localEnabled ? null : <Alert type="error" title={<FailureText failure={workspaceFailure(item)}/>}/>;
    const start = enterAfterStart ? enter : () => command.mutate({ id: item.id, signal: access.current.signal });
    if (item.retained && !item.operation) return canStart && <Button type="primary" onClick={start}>{t("console.restoreWorkspace")}</Button>;
    if (item.state === "ready" && !item.operation) {
      if (!canOpen) return null;
      if (update.failed) return update.canRecover
        ? <Button type="primary" onClick={update.recover} loading={update.pending}>{t("console.checkAndStart")}</Button>
        : null;
      const open = <Button type="primary" disabled={update.starting || update.restarting} icon={localEnabled ? undefined : <ExportOutlined aria-hidden="true"/>}
        iconPlacement="end" onClick={enter}>{t("console.openDshWorkspace")}</Button>;
      if (!update.hasUpdate) return open;
      const apply = <Button disabled={update.pending} onClick={update.confirm}>{t("console.updateAndRestart")}</Button>;
      return localEnabled ? <>{open}{apply}</> : <Space wrap size={10}>{open}{apply}</Space>;
    }
    if (item.operation === "start" || item.state === "starting") return <>{!localEnabled && <Alert type="info" title={t("console.preparingWorkspace2")}/>}
      {enterAfterStart && !target && <Button type="primary" icon={localEnabled ? undefined : <ExportOutlined aria-hidden="true"/>} iconPlacement="end" onClick={enter}>{t("console.openDshWorkspace")}</Button>}</>;
    if (item.state === "stopping") return localEnabled ? null : <Alert type="info" title={t("console.stoppingWorkspace")}/>;
    return canStart && <Button type={enterAfterStart ? "primary" : "default"} onClick={start}>
      {item.state === "failed" ? t("common.retryStartup") : enterAfterStart ? t("console.openDshWorkspace") : t("console.startWorkspace")}</Button>;
  }
  const warning = item?.error && !item.operation && (item.state === "failed" && item.persistent && item.poolId);
  const assignmentAbsent = noCloudAssignment && denied?.status === 404;
  const feedback = <>
    {warning && !localEnabled && <Alert type="warning" title={<FailureText failure={workspaceFailure(item)}/> }/>}
    {!membershipRequired && !(assignmentAbsent && !issue) && (denied || issue || workspace.error) &&
      <Alert type="error" title={denied ? <FailureText failure={denied}/> : issue || (workspace.error && <FailureText failure={workspace.error}/>)}/>}
    {update.feedback}
  </>;
  const cloudStatus: WorkbenchCardStatus = update.failed
    ? { tone: "error", label: t("common.startupFailed"), detail: "" }
    : update.starting || update.restarting ? { tone: "info", label: update.restarting ? t("common.restarting") : t("console.preparing"), detail: "" }
      : cloudCardStatus(item, workspace.isPending, !assignmentAbsent && !!(denied || workspace.error));
  const recent = item && canOpen && item.operation !== "delete" &&
    <RecentExports key={item.id} api={api} organizationId={organizationId} workspaceId={item.id} source="cloud"/>;
  return <div className="workbench-stack">
    {localEnabled && <PageHeader title={t("console.myWorkspace")} extra={<Button type="primary"
      onClick={() => setSetup({ kind: "create" })}>{t("console.connectLocalDsh")}</Button>}/>}
    {!canRead && !canManageLocal && <Alert type="info" title={t("console.yourRoleDoesNotHaveWorkspace")}/>}
    <div className="workbench-grid">
      {canRead && (localEnabled ? <WorkbenchCard source="cloud" name={t("common.cloudWorkspace")}
        status={cloudStatus}
        actions={<>{content()}{recent}</>}>{feedback}</WorkbenchCard>
        : <Card title={t("console.myWorkspace")} className="workbench"><Space orientation="vertical">{feedback}{content()}{recent}</Space></Card>)}
      {canManageLocal && !membershipRequired && (localEnabled || catalog.error || localReconnect) && <LocalWorkbenchList organizationId={organizationId} base={localBase} api={api} catalog={catalog}
        intent={setup} setIntent={setSetup} reconnect={localReconnect}/>}
    </div>
    <WorkbenchModelQuota api={api} extra={<Link to="/model-usage">{t("console.viewMyUsage")}</Link>}/>
    {update.dialog}
  </div>;
}
