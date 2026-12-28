import { currentLanguage, translate, useIssue, useT } from "@mothership/ui/i18n";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Collapse, Descriptions, Modal, Space, Tooltip, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, WorkDrawer } from "@mothership/ui";
import type { WorkbenchReconnect } from "@mothership/dsh-integration/contracts";
import type { LocalWorkbench, WorkbenchOperation } from "@mothership/workbenches/contracts";
import { ApiError, type RequestApi } from "./api";
import { localOperation, refreshForLocalRetry, unconfirmed, waitForLocalHandoff } from "./local-handoff";
import { useDshUpdate } from "./dsh-update";
import { ManagerDownload } from "./local-workbench-download";
import { localWorkbenchCommand } from "./local-workbench-command";
import { LocalWorkbenchSetup, osNames, WorkbenchCommandText, type SetupIntent } from "./local-workbench-setup";
import { submitHandoff, type WorkbenchHandoff, openWorkbenchTab, WorkbenchCard, type WorkbenchCardStatus } from "./workbench-card";

import { catalogKey, newWorkbenchRequestId, postWorkbench, retryable, type Catalog, type useWorkbenchCatalog } from "./local-workbench-api";

function readableStatus(item: LocalWorkbench): WorkbenchCardStatus {
  if (item.connectionState === "pending") return item.pairing?.status === "expired"
    ? { tone: "warning", label: translate("console.pairingCodeExpired"), detail: item.canDownloadManager ? translate("console.managerPairingExpired") : translate("console.refreshTheCommandOnThisCard") }
    : { tone: "warning", label: translate("console.awaitingPairing"), detail: translate("console.waitingForTheLocalLauncher") };
  if (item.connectionState === "offline") return { label: translate("console.deviceOffline"), detail: translate("console.reconnectOnTheOriginalDevice") };
  if (item.dshState === "ready") return { tone: "success", label: translate("console.ready"), detail: translate("console.deviceConnected") };
  if (item.dshState === "failed") return { tone: "error", label: translate("console.dshError"), detail: translate("console.deviceOnlineDshProcessUnhealthy") };
  return { tone: "info", label: translate("console.preparing"), detail: translate("console.checkingDshReadiness") };
}

const running = (operation: WorkbenchOperation | undefined) => operation?.status === "queued" || operation?.status === "dispatched";

/** A device diagnostic must never select an unrelated console message or control a retry. */
export function restartFeedback(result?: Pick<WorkbenchOperation, "status" | "errorCode">) {
  if (result?.status === "expired" || (result?.status === "failed" && result.errorCode === "RESULT_UNKNOWN"))
    return { type: "warning", title: translate("errors.RESULT_UNKNOWN") } as const;
  if (result?.status !== "failed") return;
  switch (result.errorCode) {
    case "DSH_STATE": return { type: "warning", title: translate("console.restartStateChanged") } as const;
    case "DEVICE_OFFLINE": return { type: "error", title: [translate("errors.DEVICE_OFFLINE"),
      translate("console.reconnectOnTheOriginalDevice")].join(" · ") } as const;
    case "GENERATION_CHANGED": return { type: "error", title: translate("errors.GENERATION_CHANGED") } as const;
    case "ACCESS_REVOKED": return { type: "error", title: translate("errors.ACCESS_REVOKED") } as const;
    default: return { type: "error", title: translate("console.dshRestartFailedCheckTheStartup") } as const;
  }
}

const launcherRoots = {
  macos: "~/Library/Application Support/Mothership/LocalWorkbenches",
  linux: "~/.local/share/mothership/local-workbenches",
  windows: "%LOCALAPPDATA%\\Mothership\\LocalWorkbenches",
};

/** Describes the maintenance steps that run on the bound device. */
function LocalWorkbenchRunGuide({ item, upgrade, api }: { item: LocalWorkbench; upgrade: boolean; api: RequestApi }) {
  const t = useT();
  const shell = item.targetOS === "windows" ? "PowerShell" : t("console.terminal");
  const device = { platform: location.origin, workbench: item.id, os: item.targetOS };
  let stop: string;
  let resume: string;
  let autostart: string | undefined;
  try {
    stop = localWorkbenchCommand({ ...device, action: "stop" });
    resume = localWorkbenchCommand({ ...device, action: "resume" });
    if (item.canToggleAutostart) autostart = localWorkbenchCommand({ ...device, action: "toggle-autostart" });
  } catch (error) {
    return <Alert type="error" title={<FailureText failure={error as Error}/>}/>;
  }
  const manager = item.canDownloadManager;
  const login = autostart && <div>
    {manager && <Typography.Text strong>{t("console.startAtSignIn")}</Typography.Text>}
    <Typography.Paragraph type="secondary">{t("console.startAtSignInHelp", { shell })}</Typography.Paragraph>
    <WorkbenchCommandText command={autostart} label={t("console.startAtSignInCommand")}/>
  </div>;
  const commands = <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <div>
      <Typography.Text strong>{t("common.stopWorkspace")}</Typography.Text>
      <Typography.Paragraph type="secondary">{t("console.onTheOriginalDeviceOpen")} {shell}{t("console.pasteTheStopCommandAndRun")}</Typography.Paragraph>
      <WorkbenchCommandText command={stop} label={t("console.stopCommand")} copyLabel={t("console.copyStopCommand")}/>
    </div>
    <div>
      <Typography.Text strong>{t("console.restartWithTheNewVersion")}</Typography.Text>
      <Typography.Paragraph type="secondary">{t("console.afterTheWorkspaceStopsUseThe")} {shell} {t("console.toRunTheStartCommandWhen")}</Typography.Paragraph>
      <WorkbenchCommandText command={resume} label={t("common.startCommand")} copyLabel={t("console.copyStartCommand")}/>
    </div>
    {manager && login}
  </Space>;
  return <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <div>
      <Typography.Title level={5}>{upgrade ? t("console.updateLauncher") : manager ? t("console.managerTitle") : t("console.stopAndRestart")}</Typography.Title>
      <Typography.Text type="secondary">{manager
        ? upgrade ? t("console.managerUpgrade") : t("console.managerHelp")
        : upgrade ? t("console.updateLauncherSteps") : t("console.forANormalRestartClickYour")}</Typography.Text>
    </div>
    {manager && <ManagerDownload api={api} item={item}/>}
    <Collapse size="small" defaultActiveKey={!manager && upgrade ? ["commands"] : []} items={[
      { key: "commands", label: manager ? t("console.managerAdvanced") : t("console.stopAndStartCommands"), children: commands },
      ...(!manager && login ? [{ key: "autostart", label: t("console.startAtSignIn"), children: login }] : []),
      { key: "uninstall", label: t("console.uninstallLocalDsh"), children: <>
        {autostart && <Typography.Paragraph type="secondary">{t("console.disableBeforeUninstall")}</Typography.Paragraph>}
        <Typography.Paragraph type="secondary">{t("console.runTheStopCommandOnThe")}</Typography.Paragraph>
        <Typography.Paragraph code style={{ overflowWrap: "anywhere" }}>{launcherRoots[item.targetOS]}</Typography.Paragraph>
        {item.targetOS === "linux" && <Typography.Paragraph type="secondary">
          {t("console.ifYouConfigured")} <Typography.Text code>XDG_DATA_HOME</Typography.Text>{t("console.lookUnderThatPathIn")} <Typography.Text code>mothership/local-workbenches</Typography.Text>。
        </Typography.Paragraph>}
        <Typography.Paragraph type="secondary">{t("console.ifYouSet")} <Typography.Text code>MOTHERSHIP_LOCAL_WORKBENCH_ROOT</Typography.Text>{t("console.openTheDirectorySpecifiedByThat")}</Typography.Paragraph>
        <Typography.Paragraph type="secondary">{t("console.instanceFolder")}</Typography.Paragraph>
        <Typography.Paragraph type="secondary">{t("console.toRemoveTheSharedLauncherAnd")}</Typography.Paragraph>
      </> },
    ]}/>
  </Space>;
}

/** Device actions and their in-flight requests are owned by the selected local row. */
function LocalCard({ item, base, api, onSetup, reconnect, refresh }: {
  item: LocalWorkbench; base: string; api: RequestApi; onSetup: (intent: SetupIntent) => void;
  reconnect?: WorkbenchReconnect; refresh: () => Promise<unknown>;
}) {
  const t = useT();
  const client = useQueryClient();
  const path = base + "/" + item.id;
  const [managing, setManaging] = useState<false | "manage" | "upgrade">(false);
  const [confirm, setConfirm] = useState<"remove" | "restart">();
  const [issue, setIssue] = useIssue();
  const [opening, setOpening] = useState<"local" | "relay">();
  const [cancelled, setCancelled] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const pending = !!opening || submitting;
  const [operation, setOperation] = useState<WorkbenchOperation>();
  const access = useRef(new AbortController());
  const launch = useRef<ReturnType<typeof openWorkbenchTab>>(null);
  const actionBusy = useRef(false);
  const reconnectOnce = useRef(false);
  const retryRestart = useRef<{ key: string; generation: number } | undefined>(undefined);
  useEffect(() => () => { access.current.abort(); launch.current?.tab.close(); }, []);

  const status = useQuery({
    queryKey: ["workbench-operation", path, operation?.id],
    queryFn: ({ signal }) => api<WorkbenchOperation>(path + "/operations/" + operation!.id, "GET", undefined, signal),
    enabled: running(operation),
    refetchInterval: query => running(query.state.data ?? operation) ? 2000 : false,
  });
  const result = status.data ?? operation;
  const restartIssue = restartFeedback(result);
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
  const needsLauncherUpgrade = update.needsLauncherUpgrade || item.localOpenUnavailable === "launcher";
  const localHint = item.localOpenUnavailable && {
    launcher: t("console.upgradeLocalLauncher"),
    runtime: update.hasUpdate ? t("console.upgradeLocalRuntime") : t("console.contactAdminForLocalRuntime"),
    unavailable: t("console.localOpenUnavailable"),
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
      if (target && !localHint) setIssue(!canOpen || openDisabled ? "console.originalWorkspaceNotReadyCheckDevice"
        : "console.originalLocalOpenUnavailable");
      return;
    }
    if (!target) {
      launch.current = openWorkbenchTab();
      if (!launch.current) { setIssue("console.popUpBlockedAllowPopUps"); return; }
    }
    const pendingLaunch = launch.current;
    actionBusy.current = true;
    setOpening(mode);
    setIssue(undefined);
    try {
      const original = target ? { returnTo: target.returnTo, expectedOriginId: target.originId } : undefined;
      const result = await api<WorkbenchHandoff & { operationId?: string }>(path + "/connect", "POST",
        direct ? { mode, expectedGeneration: item.bindingGeneration, ...original } : original,
        direct ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : signal);
      if (signal.aborted) return;
      const latest = client.getQueryData<Catalog>(catalogKey(base))?.find(row => row.id === item.id && row.source === "local");
      if (latest?.source !== "local" || latest.bindingGeneration !== item.bindingGeneration ||
          !latest.allowedActions.includes(direct ? "openLocal" : "open")) {
        setIssue("console.workspaceStatusChangedCheckTheDevice");
        return;
      }
      const operation = direct ? localOperation(result, target?.originId) : undefined;
      if (target) submitHandoff(result);
      else if (pendingLaunch && !pendingLaunch.tab.closed) {
        submitHandoff(result, pendingLaunch);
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
        if (error instanceof ApiError && error.code === "GENERATION_CHANGED") setIssue("console.deviceReboundCheckTheCurrentDevice");
        else if (error instanceof ApiError && error.status === 401) setIssue("console.localSessionExpired");
        else if (direct && (error instanceof TypeError || error instanceof DOMException)) setIssue(unconfirmed);
        else setIssue(error as Error);
        void refresh();
      }
    } finally {
      if (launch.current === pendingLaunch) { pendingLaunch?.tab.close(); launch.current = null; }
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
      if (!signal.aborted) { setConfirm(undefined); setIssue(error as Error); void refresh(); }
    } finally {
      actionBusy.current = false;
      if (!signal.aborted) setSubmitting(false);
    }
  }

  const cardStatus: WorkbenchCardStatus = update.restarting || restarting
    ? { tone: "info", label: t("common.restarting"), detail: t("console.waitingForDsh") }
    : readableStatus({ ...item, dshState: update.dsh ?? item.dshState });
  const lastSeen = item.lastSeenAt && item.connectionState === "offline"
    ? t("console.lastOnline") + new Date(item.lastSeenAt).toLocaleString(currentLanguage()) : "";
  return <>
    <WorkbenchCard source="local" name={item.name} status={{ ...cardStatus,
      detail: `${osNames[item.targetOS]} · ${cardStatus.detail}${lastSeen}` }} actions={<>
      {canOpen && <Tooltip title={<span style={{ whiteSpace: "pre-line" }}>{t("console.relayHint")}</span>} trigger={["hover", "focus"]}>
        <Button type="primary" className={canOpenLocal ? "workbench-open" : undefined} disabled={openDisabled || pending} loading={opening === "relay"}
          onClick={() => void openDevice("relay")}>{canOpenLocal ? t("console.openWorkspace") : t("console.openDshWorkspace")}</Button>
      </Tooltip>}
      {canOpenLocal && <Tooltip title={<span style={{ whiteSpace: "pre-line" }}>{t("console.localOpenHint")}</span>} trigger={["hover", "focus"]}>
        <Button className="workbench-open" disabled={openDisabled || pending} loading={opening === "local"}
          onClick={() => void openDevice("local")}>{t("console.openLocally")}</Button>
      </Tooltip>}
      {update.hasUpdate && <Button disabled={pending || update.pending} onClick={update.confirm}>{t("console.updateAndRestart")}</Button>}
      {update.canRecover && <Button type="primary" disabled={pending} loading={update.pending}
        onClick={() => { setOperation(undefined); setIssue(undefined); update.recover(); }}>{t("console.checkAndStart")}</Button>}
      {allowed.has("pair") && <Button disabled={pending} onClick={() => onSetup({ kind: "pair", item })}>
        {item.canDownloadManager ? t("console.continuePairing") : item.pairing?.status === "expired" ? t("console.refreshCommand") : t("console.viewConnectionCommand")}</Button>}
      {allowed.has("resume") && <Button disabled={pending} onClick={() => onSetup({ kind: "resume", item })}>{t("console.restoreOnOriginalDevice")}</Button>}
      {canRestart && <Button disabled={pending || busy} onClick={() => setConfirm("restart")}>{t("console.restartDsh")}</Button>}
      <Button type="link" disabled={pending} aria-label={t("console.manage", { name: item.name })} onClick={() => {
        setIssue(undefined);
        setCancelled(false);
        setManaging(needsLauncherUpgrade ? "upgrade" : "manage");
      }}>{t("console.manageWorkspace")}</Button>
    </>}>
      {update.feedback}
      {item.launcherUpdateAvailable && !needsLauncherUpgrade &&
        <Button type="link" size="small" disabled={pending} onClick={() => {
          setIssue(undefined);
          setCancelled(false);
          setManaging("upgrade");
        }}>{t("console.launcherUpdateAvailable")}</Button>}
      {canOpen && !canOpenLocal && localHint && <Typography.Text type="secondary">{localHint}</Typography.Text>}
      {cancelled && canOpenLocal && !openDisabled && <Alert type="warning"
        title={t("console.localOpenCancelled")}/>}
      {issue && !managing && <Alert type="error" title={issue}/>}
      {restarting && <Alert type="info" title={t("console.restartingDsh")}/>}
      {restartIssue && <Alert {...restartIssue}/>}
      {status.error && <Alert type="warning" title={t("console.couldNotReadRestartResult")} action={
        <Button size="small" onClick={() => void status.refetch()}>{t("common.retry")}</Button>}/>}
    </WorkbenchCard>
    {update.dialog}
    {managing && <WorkDrawer open title={t("console.manageLocalWorkspace")} submitting={pending} navigationConfirming={confirm === "remove"}
      onClose={() => setManaging(false)} footer={close => <Button disabled={pending} onClick={close}>{t("console.backToWorkspace2")}</Button>}>
      <Space orientation="vertical" size="large" style={{ width: "100%" }}>
        <div>
          <Typography.Title level={4} style={{ overflowWrap: "anywhere" }}>{item.name}</Typography.Title>
          <Typography.Text type="secondary">{osNames[item.targetOS]} · {cardStatus.label}</Typography.Text>
        </div>
        <Descriptions size="small" column={1} items={[{ key: "id", label: t("console.workspaceId"),
          children: <Typography.Text style={{ overflowWrap: "anywhere" }}>{item.id}</Typography.Text> }]}/>
        {issue && <Alert type="error" title={issue}/>}
        {item.bindingGeneration > 0 && <LocalWorkbenchRunGuide key={item.bindingGeneration} api={api} item={item} upgrade={managing === "upgrade"}/>}
        {allowed.has("rebind") && <div>
          <Typography.Title level={5}>{t("console.changeComputer")}</Typography.Title>
          <Typography.Paragraph type="secondary">{t("console.takeOverThisWorkspaceOnA")}</Typography.Paragraph>
          <Button disabled={pending} onClick={() => {
            setManaging(false);
            onSetup({ kind: "rebind", item });
          }}>{t("console.rebindToNewDevice")}</Button>
        </div>}
        {allowed.has("remove") && <div>
          <Typography.Title level={5}>{t("console.removeRegistration")}</Typography.Title>
          <Typography.Paragraph type="secondary">{t("console.revokeAccessAndKeepLocalFiles")}</Typography.Paragraph>
          <Button danger disabled={pending} onClick={() => setConfirm("remove")}>{t("console.removeWorkspaceRegistration")}</Button>
        </div>}
      </Space>
    </WorkDrawer>}
    {confirm && <Modal open title={confirm === "remove" ? t("console.removeRegistrationFor", { name: item.name }) : t("console.restartDshOn", { name: item.name })}
      okText={confirm === "remove" ? t("console.removeRegistration") : t("console.restartDsh")} cancelText={t("common.cancel")} confirmLoading={pending}
      okButtonProps={{ danger: true, disabled: confirm === "restart" && (!canRestart || busy) }}
      closable={!pending} keyboard={!pending} mask={{ closable: !pending }}
      onOk={() => void submitAction()} onCancel={() => { if (!pending) setConfirm(undefined); }}>
      {confirm === "remove" ? t("console.theDeviceAndOpenPagesWill") : t("console.restartingInterruptsDshSessionsAndRunning")}
    </Modal>}
  </>;
}

/** Keeps setup secrets in the mounted drawer and displays independent status for each local device. */
export function LocalWorkbenchList({ api, base, catalog, intent, setIntent, reconnect }: {
  api: RequestApi; base: string; catalog: ReturnType<typeof useWorkbenchCatalog>;
  intent: SetupIntent | undefined; setIntent: (intent: SetupIntent | undefined) => void;
  reconnect?: WorkbenchReconnect;
}) {
  const t = useT();
  const client = useQueryClient();
  const unauthorized = catalog.error instanceof ApiError && [401, 403].includes(catalog.error.status);
  const items = unauthorized ? [] : (catalog.data ?? []).filter(row => row.source === "local");
  useEffect(() => { if (unauthorized) setIntent(undefined); }, [unauthorized]);
  const refresh = catalog.refetch;
  async function saveItem(workbench: LocalWorkbench) {
    await client.cancelQueries({ queryKey: catalogKey(base), exact: true });
    client.setQueryData<Catalog>(catalogKey(base), old => {
      const rows = old ?? [];
      if (!rows.some(row => row.id === workbench.id)) return [...rows, workbench];
      return rows.map(row => {
        if (row.id !== workbench.id || row.source !== "local") return row;
        // The issuance describes the replacement OS. Keep managing the old device until redemption.
        if (workbench.pairing && workbench.pairing.targetOS !== workbench.targetOS)
          return { ...workbench, canDownloadManager: row.canDownloadManager };
        return workbench;
      });
    });
    void refresh();
  }
  return <>
    {catalog.error && <Alert type="error" title={<FailureText failure={catalog.error}/>} action={retryable(catalog.error) ?
      <Button size="small" aria-label={t("console.reloadLocalWorkspaces")} onClick={() => void refresh()}>{t("common.retry")}</Button> : undefined}/>}
    {reconnect && !unauthorized && !catalog.isPending && !items.some(item => item.id === reconnect.workspaceId) &&
      <Alert type="error" title={t("console.workspaceNoLongerAccessibleReturnTo")}/>}
    {items.map(item => <LocalCard key={item.id + ":" + item.bindingGeneration} item={item} api={api} base={base} onSetup={setIntent}
      reconnect={item.id === reconnect?.workspaceId ? reconnect : undefined} refresh={refresh}/>)}
    {intent && !unauthorized && <LocalWorkbenchSetup key={intent.kind + (intent.kind === "create" ? "" : intent.item.id)}
      intent={intent} items={items} api={api} base={base} onSave={saveItem} onClose={() => setIntent(undefined)}/>}
  </>;
}
