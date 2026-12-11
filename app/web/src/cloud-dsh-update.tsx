import { useEffect, useRef, useState } from "react";
import { Alert, Modal } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { DshUpdateStatus, DshUpdateRequest } from "@mothership/dsh-integration/contracts";
import { ApiError, type RequestApi } from "./api";
import { newWorkbenchRequestId } from "./local-workbench-api";

/** Checks the full artifact identity and only exposes actions for an operable instance. */
function available(status: DshUpdateStatus | undefined): status is DshUpdateStatus & { runningSha256: string } {
  return !!status && status.capability === "supported" && status.compatible && status.dsh === "ready" &&
    !!status.runningSha256 && status.runningSha256 !== status.recommendedSha256 && !inProgress(status);
}

function inProgress(status: DshUpdateStatus | undefined) {
  return status?.operation?.phase === "preparing" || status?.operation?.phase === "restarting";
}

/** Shows only the first six characters without using them as artifact identity. */
export function DshUpdateDigest({ from, to }: { from: string; to: string }) {
  return <code dir="ltr" title={from + " → " + to} aria-label={`当前 ${from.slice(0, 6)}，更新到 ${to.slice(0, 6)}`}>
    {from.slice(0, 6)} → {to.slice(0, 6)}
  </code>;
}

/** Owns the member-facing update request and observes its outcome through the same instance. */
export function useCloudDshUpdate(api: RequestApi, url: string | undefined, workspaceRevision: string | undefined) {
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
    queryKey: ["cloud-dsh-update", url, workspaceRevision],
    enabled: !!url,
    queryFn: ({ signal }) => api<DshUpdateStatus | null>(url!, "GET", undefined, AbortSignal.any([signal, AbortSignal.timeout(8_000)])),
    retry: false,
    refetchInterval: ({ state }) => inProgress(state.data ?? undefined) || checkingOperation ? 1000 :
      state.data?.dsh === "starting" ? 2500 : 10000,
    refetchOnWindowFocus: "always",
  });
  // Stale data never authorizes a second control-plane request after losing access.
  const status = url && !query.isError ? query.data ?? undefined : undefined;
  const progress = inProgress(status);
  const preparing = status?.operation?.phase === "preparing";
  const starting = status?.capability === "supported" && status.dsh === "starting";
  const restarting = status?.operation?.phase === "restarting";
  const failed = status?.capability === "supported" && status.dsh === "failed";
  const canRecover = failed && status.recoveryAllowed && !progress;
  const hasUpdate = available(status);
  const sameConfirmation = hasUpdate && !!confirmation && status.instanceId === confirmation.instanceId &&
    status.runningSha256 === confirmation.runningSha256 && status.recommendedSha256 === confirmation.recommendedSha256;
  const beforeStopFailed = status?.operation?.phase === "failed" && status.dsh === "ready";
  useEffect(() => {
    if (!checkingOperation) return;
    if (status?.operation?.requestId === checkingOperation) {
      setCheckingOperation(undefined);
      setError(undefined);
      return;
    }
    const timer = setTimeout(() => setCheckingOperation(undefined), 5000);
    return () => clearTimeout(timer);
  }, [checkingOperation, status?.operation?.requestId]);

  async function submit(expected: DshUpdateStatus | "recovery") {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(undefined);
    try {
      const target = expected === "recovery" ? (await query.refetch({ throwOnError: true })).data : expected;
      if (controller.signal.aborted || !target ||
          (expected === "recovery" ? target.dsh !== "failed" || !target.recoveryAllowed : !sameConfirmation)) return;
      const body: DshUpdateRequest = {
        requestId: newWorkbenchRequestId(), expectedInstanceId: target.instanceId,
        expectedRunningSha256: target.runningSha256, expectedRecommendedSha256: target.recommendedSha256,
      };
      setConfirmation(undefined);
      setCheckingOperation(body.requestId);
      await api(url, "POST", body, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (reason instanceof ApiError && reason.status < 500) setCheckingOperation(undefined);
        setError(reason instanceof ApiError && [401, 403, 404].includes(reason.status) ? "工作台访问已失效。" :
          reason instanceof ApiError && reason.status === 409 ? "工作台状态已变化，请检查后重新确认。" :
            "暂时无法确认操作结果，正在重新检查工作台状态。");
      }
    } finally {
      if (!controller.signal.aborted) {
        await query.refetch();
        if (!controller.signal.aborted) { request.current = null; setPending(false); }
      }
    }
  }

  const targetHash = status?.operation?.targetSha256 ?? status?.selectedSha256;
  const feedback = <>
    {hasUpdate && <p className="workbench-update-note">有新版本 <DshUpdateDigest from={status.runningSha256} to={status.recommendedSha256}/></p>}
    {preparing && <p className="workbench-card-detail" role="status">正在准备 DSH 更新…</p>}
    {restarting && <p className="workbench-card-detail" role="status">正在重启 DSH，等待工作台就绪…</p>}
    {starting && !progress && <p className="workbench-card-detail" role="status">正在准备 DSH…</p>}
    {failed && <div className="workbench-card-detail" role="alert">
      <strong>DSH 启动失败</strong>
      <div>{targetHash ? <>扩展 <code title={targetHash}>{targetHash.slice(0, 6)}</code> 未能启动。</> : null}工作台文件和开发工具已保留。</div>
    </div>}
    {!progress && !restarting && (error || beforeStopFailed) && <Alert type="warning"
      title={error ?? "更新未完成，当前工作台仍可使用。"}/>}
    {url && query.error instanceof ApiError && query.error.code === "RELAY_UNREACHABLE" &&
      <Alert type="warning" title="暂时无法检查 DSH 状态，请检查工作台连接。"/>}
  </>;
  return {
    hasUpdate, canRecover, starting, restarting, failed, pending: pending || !!checkingOperation,
    feedback,
    confirm: () => { if (hasUpdate && !pending && !checkingOperation) setConfirmation(status); },
    recover: () => { if (canRecover && !checkingOperation) void submit("recovery"); },
    dialog: confirmation && confirmation.runningSha256 && <Modal open title="更新并重启 DSH？" width={400}
      okText="更新并重启" cancelText="取消" closable={false}
      cancelButtonProps={{ autoInsertSpace: false }}
      onCancel={() => setConfirmation(undefined)} onOk={() => void submit(confirmation)} okButtonProps={{ disabled: !sameConfirmation || pending }}>
      <p className="workbench-card-detail">云端工作台 · Mothership 扩展</p>
      <p><DshUpdateDigest from={confirmation.runningSha256} to={confirmation.recommendedSha256}/></p>
      <p>重启会中断当前任务。工作台文件和已安装的开发工具会保留。</p>
      {!sameConfirmation && <p role="alert">工作台状态已变化，请关闭后重新检查。</p>}
    </Modal>,
  };
}
