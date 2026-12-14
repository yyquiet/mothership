import { useEffect, useRef, useState } from "react";
import { Alert, Modal } from "antd";
import { useQuery } from "@tanstack/react-query";
import { dshUpdateAvailable, dshUpdateInProgress, dshUpdateOutcome, dshUpdateWarning, type DshUpdateStatus, type DshUpdateRequest } from "@mothership/dsh-integration/contracts";
import { ApiError, type RequestApi } from "./api";
import { newWorkbenchRequestId } from "./local-workbench-api";

function inProgress(status: DshUpdateStatus | undefined) {
  return dshUpdateInProgress(status?.operation?.phase);
}

/** Shows only the first six characters without using them as artifact identity. */
export function DshUpdateDigest({ from, to }: { from: string; to: string }) {
  return <code dir="ltr" title={from + " → " + to} aria-label={`当前 ${from.slice(0, 6)}，更新到 ${to.slice(0, 6)}`}>
    {from.slice(0, 6)} → {to.slice(0, 6)}
  </code>;
}

/** Owns the member-facing update request and observes its outcome through the same instance. */
export function useDshUpdate(api: RequestApi, url: string | undefined, workspaceRevision: string | number | undefined, localName?: string) {
  const local = localName !== undefined;
  const [confirmation, setConfirmation] = useState<DshUpdateStatus>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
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
  const outcome = status && dshUpdateOutcome(status, local ? "local" : "cloud");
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
      setError("暂时无法确认操作结果，请检查工作台状态。");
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
        setError("工作台状态已变化，请检查后重新确认。");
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
          setError([401, 403, 404].includes(reason.status) ? "工作台访问已失效。" : "工作台状态已变化，请检查后重新确认。");
        } else if (!submitted) {
          setError("暂时无法检查工作台状态，请稍后重试。");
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
    {hasUpdate && <p className="workbench-update-note">有新版本 <DshUpdateDigest from={status.runningSha256} to={status.recommendedSha256}/></p>}
    {preparing && <p className="workbench-card-detail" role="status">正在准备运行包…</p>}
    {restarting && <p className="workbench-card-detail" role="status">
      {rollingBack ? "启动失败，正在回退到上一个运行包…" : "正在重启 DSH，连接会短暂断开…"}
    </p>}
    {starting && !progress && <p className="workbench-card-detail" role="status">正在准备 DSH…</p>}
    {!pending && checkingOperation && !progress && !outcome && <p role="status">正在确认操作结果…</p>}
    {!progress && (error || outcome) && <Alert type={failed ? "error" : "warning"} title={error ?? outcome}
      description={canRecover ? "工作台文件和开发工具已保留。可重新检查并启动当前推荐的运行包。" : undefined}/>}
    {url && unreachable && !checkingOperation && !progress &&
      <Alert type="warning" title="暂时无法检查 DSH 状态，请检查工作台连接。"/>}
  </>;
  return {
    hasUpdate, canRecover, starting, restarting, failed, progress, dsh: status?.dsh, pending: pending || !!checkingOperation,
    feedback,
    confirm: () => { if (hasUpdate && !pending && !checkingOperation) setConfirmation(status); },
    recover: () => { if (canRecover && !checkingOperation) void submit("recovery"); },
    dialog: confirmation && confirmation.runningSha256 && <Modal open title="更新并重启 DSH？" width={400}
      okText="更新并重启" cancelText="取消" closable={false}
      cancelButtonProps={{ autoInsertSpace: false }}
      onCancel={() => setConfirmation(undefined)} onOk={() => void submit(confirmation)} okButtonProps={{ disabled: !sameConfirmation || pending }}>
      <p className="workbench-card-detail">{local ? `本地工作台运行包 · ${localName}` : "云端工作台运行包"}</p>
      <p><DshUpdateDigest from={confirmation.runningSha256} to={confirmation.recommendedSha256}/></p>
      <p>{dshUpdateWarning}</p>
      {!sameConfirmation && <p role="alert">工作台状态已变化，请关闭后重新检查。</p>}
    </Modal>,
  };
}
