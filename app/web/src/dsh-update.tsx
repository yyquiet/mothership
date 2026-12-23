import { useIssue, useT } from "@mothership/ui/i18n";
import { useEffect, useRef, useState } from "react";
import { Alert, Modal } from "antd";
import { useQuery } from "@tanstack/react-query";
import { dshUpdateAvailable, dshUpdateInProgress, dshUpdateOutcomeKey, type DshUpdateStatus, type DshUpdateRequest } from "@mothership/dsh-integration/contracts";
import { ApiError, type RequestApi } from "./api";
import { newWorkbenchRequestId } from "./local-workbench-api";

function inProgress(status: DshUpdateStatus | undefined) {
  return dshUpdateInProgress(status?.operation?.phase);
}

/** Shows only the first six characters without using them as artifact identity. */
export function DshUpdateDigest({ from, to }: { from: string; to: string }) {
  const t = useT();
  return <code dir="ltr" title={from + " → " + to} aria-label={t("console.runtimeUpdate", { value: from.slice(0, 6), value2: to.slice(0, 6) })}>
    {from.slice(0, 6)} → {to.slice(0, 6)}
  </code>;
}

/** Owns the member-facing update request and observes its outcome through the same instance. */
export function useDshUpdate(api: RequestApi, url: string | undefined, workspaceRevision: string | number | undefined, localName?: string) {
  const t = useT();
  const local = localName !== undefined;
  const [confirmation, setConfirmation] = useState<DshUpdateStatus>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useIssue();
  const [checkingOperation, setCheckingOperation] = useState<string>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setConfirmation(undefined);
    setPending(false);
    setError(undefined);
    setCheckingOperation(undefined);
    return () => { request.current?.abort(); request.current = null; };
  }, [url, workspaceRevision]);

  const query = useQuery({
    queryKey: ["dsh-update", url, workspaceRevision],
    enabled: !!url,
    queryFn: ({ signal }) => api<DshUpdateStatus | null>(url!, "GET", undefined, AbortSignal.any([signal, AbortSignal.timeout(8_000)])),
    retry: false,
    refetchInterval: ({ state }) => inProgress(state.data ?? undefined) || checkingOperation ? 1000 :
      state.data?.dsh === "starting" ? 2500 : 10000,
    refetchOnWindowFocus: "always",
  });
  // Retain only in-flight progress across a temporary disconnect, never stale actions.
  const unreachable = query.error instanceof ApiError && query.error.code === "RELAY_UNREACHABLE";
  const status = url && (!query.isError || (unreachable && inProgress(query.data ?? undefined))) ? query.data ?? undefined : undefined;
  const progress = inProgress(status);
  const preparing = status?.operation?.phase === "preparing";
  const starting = status?.dsh === "starting";
  const rollingBack = status?.operation?.phase === "rollingBack";
  const restarting = rollingBack || status?.operation?.phase === "restarting";
  const failed = status?.dsh === "failed" && !progress;
  const canRecover = failed && status.compatible && status.recoveryAllowed;
  const hasUpdate = dshUpdateAvailable(status);
  const sameConfirmation = hasUpdate && !!confirmation && status.instanceId === confirmation.instanceId &&
    status.runningSha256 === confirmation.runningSha256 && status.recommendedSha256 === confirmation.recommendedSha256;
  const outcomeKey = status && dshUpdateOutcomeKey(status, local ? "local" : "cloud");
  const outcome = outcomeKey && t(`console.${outcomeKey}`);
  useEffect(() => {
    // A status poll may finish before the POST times out. Keep its ID until the POST has settled.
    if (pending || !checkingOperation) return;
    if (status?.operation?.requestId === checkingOperation) {
      setCheckingOperation(undefined);
      setError(undefined);
      return;
    }
    const timer = setTimeout(() => {
      setCheckingOperation(undefined);
      setError("console.couldNotConfirmTheResultCheck");
    }, 5000);
    return () => clearTimeout(timer);
  }, [pending, checkingOperation, status?.operation?.requestId]);

  async function submit(expected: DshUpdateStatus | "recovery") {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    let submitted = false;
    setPending(true);
    setError(undefined);
    try {
      const target = expected === "recovery" ? (await query.refetch({ throwOnError: true })).data : expected;
      if (controller.signal.aborted) return;
      if (!target || (expected === "recovery"
        ? target.dsh !== "failed" || !target.compatible || !target.recoveryAllowed || inProgress(target) || target.instanceId !== status?.instanceId ||
          target.recommendedSha256 !== status.recommendedSha256 || target.runningSha256 !== status.runningSha256
        : !sameConfirmation)) {
        setError("console.workspaceStatusChangedCheckAndConfirm");
        return;
      }
      const body: DshUpdateRequest = {
        requestId: newWorkbenchRequestId(), expectedInstanceId: target.instanceId,
        expectedRunningSha256: target.runningSha256, expectedRecommendedSha256: target.recommendedSha256,
      };
      setConfirmation(undefined);
      submitted = true;
      setCheckingOperation(body.requestId);
      await api(url, "POST", body, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (reason instanceof ApiError && reason.status < 500) {
          setCheckingOperation(undefined);
          setError([401, 403, 404].includes(reason.status) ? "console.workspaceAccessExpired" : "console.workspaceStatusChangedCheckAndConfirm");
        } else if (!submitted) {
          setError("console.couldNotCheckWorkspaceStatusTry");
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        await query.refetch();
        if (!controller.signal.aborted) { request.current = null; setPending(false); }
      }
    }
  }

  const feedback = <>
    {hasUpdate && <p className="workbench-update-note">{t("console.updateAvailable")} <DshUpdateDigest from={status.runningSha256} to={status.recommendedSha256}/></p>}
    {preparing && <p className="workbench-card-detail" role="status">{t("console.preparingRuntime")}</p>}
    {restarting && <p className="workbench-card-detail" role="status">
      {rollingBack ? t("console.startupFailedRestoringThePreviousRuntime") : t("console.restartingDshExpectABriefInterruption")}
    </p>}
    {starting && !progress && <p className="workbench-card-detail" role="status">{t("console.preparingDsh")}</p>}
    {!pending && checkingOperation && !progress && !outcome && <p role="status">{t("console.checkingTheResult")}</p>}
    {!progress && (error || outcome) && <Alert type={failed ? "error" : "warning"} title={error ?? outcome}
      description={canRecover ? t("console.yourFilesAndToolsAreSafe") : undefined}/>}
    {url && unreachable && !checkingOperation && !progress &&
      <Alert type="warning" title={t("console.couldNotCheckDshStatusCheck")}/>}
  </>;
  return {
    hasUpdate, canRecover, starting, restarting, failed, progress, dsh: status?.dsh, pending: pending || !!checkingOperation,
    feedback, needsLauncherUpgrade: outcomeKey === "runtimeUpgradeLauncher",
    confirm: () => { if (hasUpdate && !pending && !checkingOperation) setConfirmation(status); },
    recover: () => { if (canRecover && !checkingOperation) void submit("recovery"); },
    dialog: confirmation && confirmation.runningSha256 && <Modal open title={t("console.updateAndRestartDsh")} width={400}
      okText={t("console.updateAndRestart")} cancelText={t("common.cancel")} closable={false}
      cancelButtonProps={{ autoInsertSpace: false }}
      onCancel={() => setConfirmation(undefined)} onOk={() => void submit(confirmation)} okButtonProps={{ disabled: !sameConfirmation || pending }}>
      <p className="workbench-card-detail">{local ? t("console.localWorkspaceRuntime", { localName }) : t("console.cloudWorkspaceRuntime")}</p>
      <p><DshUpdateDigest from={confirmation.runningSha256} to={confirmation.recommendedSha256}/></p>
      <p>{t("console.runtimeWarning")}</p>
      {!sameConfirmation && <p role="alert">{t("console.workspaceStatusChangedCloseAndCheck")}</p>}
    </Modal>,
  };
}
