import { createElement as h, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { dshResourceBindingHeader, dshWorkbenchRestartPath, dshWorkbenchUpdatePath } from "../../contracts.ts";
import { apiData, apiError } from "../api.mjs";

const unknownOutcome = "无法确认重启结果，请重新连接工作台查看。";
const failedStart = "DSH 启动失败。请返回 Mothership 的「我的工作台」重新检查并启动。";
const legacy = "legacy";
const inProgress = phase => phase === "preparing" || phase === "restarting";

function requestId() {
  // Intranet HTTP workbenches may not have Crypto.randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

function boundRequest(path, binding, signal, method = "GET", body, timeout = 8000) {
  return fetch(path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { [dshResourceBindingHeader]: binding, ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
}

/** Only accept replies from the same member and instance as the confirmation. */
async function boundResult(response, binding) {
  if (response.headers.get(dshResourceBindingHeader) !== binding)
    throw Object.assign(new Error("工作台身份已变化，请重新打开页面。"), { status: 401 });
  try { return apiData(await response.json(), response); }
  catch { throw new Error("无法读取工作台响应，请重新打开菜单。"); }
}

async function readUpdateStatus(binding, signal, allowLegacy = false) {
  const response = await boundRequest(dshWorkbenchUpdatePath, binding, signal);
  if (!response.ok) {
    const failure = apiError(await response.json().catch(() => null), response);
    if (allowLegacy && response.status === 404 && failure?.code === "WORKSPACE_UNAVAILABLE") return legacy;
    throw Object.assign(new Error([401, 403].includes(response.status)
      ? "工作台访问已失效，请返回 Mothership 重新进入。" : "暂时无法检查 DSH 更新，请重新打开菜单。"), { status: response.status });
  }
  const status = await boundResult(response, binding);
  if (allowLegacy && status?.capability === legacy) return legacy;
  if (!status || status.capability !== "supported")
    throw Object.assign(new Error("无法读取 DSH 更新状态，请重新打开菜单。"), { status: 409 });
  return status;
}

/** Pins both the restart confirmation and the observed result to the member's exact instance. */
export function RestartDialog({ target, consoleUrl, onClose }) {
  const dialog = useRef(null), observation = useRef(null), submitting = useRef(false);
  const heading = useId();
  const [status, setStatus] = useState(null);
  const [phase, setPhase] = useState(null);
  const [error, setError] = useState("");
  const [recover, setRecover] = useState(false);
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    observation.current = controller;
    async function check() {
      try {
        const state = target.workbench?.source === "cloud"
          ? await readUpdateStatus(target.binding, controller.signal, true) : legacy;
        if (controller.signal.aborted) return;
        if (state !== legacy && state.dsh === "failed") {
          setRecover(true);
          setError(failedStart);
        } else if (state !== legacy && !state.compatible) {
          setError("当前工作台与平台扩展不兼容，请联系管理员升级底座。");
        } else if (state !== legacy && (state.dsh !== "ready" || inProgress(state.operation?.phase))) {
          setError("DSH 正在准备或重启，请稍候。");
        }
        setStatus(state);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason.message || "暂时无法检查 DSH 更新，请重新打开菜单。");
      }
    }
    void check();
    return () => controller.abort();
  }, [target]);

  const busy = !!phase;
  const update = status && status !== legacy && status.compatible && status.runningSha256 &&
    status.runningSha256 !== status.recommendedSha256;
  const submit = async () => {
    if (submitting.current || !status || !target.binding) return;
    submitting.current = true;
    const { signal } = observation.current;
    setPhase(update ? "preparing" : "restarting");
    try {
      if (status === legacy) {
        const response = await boundRequest(dshWorkbenchRestartPath, target.binding, signal, "POST", undefined, 60_000);
        if (!response.ok) throw new Error(apiError(await response.json().catch(() => null), response)?.message || unknownOutcome);
        if (response.status !== 200 || await boundResult(response, target.binding) !== null) throw new Error(unknownOutcome);
        location.reload();
        return;
      }
      const id = requestId();
      const body = { requestId: id, expectedInstanceId: status.instanceId,
        expectedRunningSha256: status.runningSha256, expectedRecommendedSha256: status.recommendedSha256 };
      // A lost response can still have accepted the request. Observe it through GET and never replay the write.
      const response = await boundRequest(dshWorkbenchUpdatePath, target.binding, signal, "POST", body, 10_000).catch(() => null);
      if (response && response.status < 500 && !response.ok) {
        const failure = apiError(await response.json().catch(() => null), response);
        throw new Error(response.status === 409 ? "工作台状态已变化，请重新打开菜单并确认。" : failure?.message || unknownOutcome);
      }
      if (response?.ok) {
        const receipt = await boundResult(response, target.binding);
        if (![200, 202].includes(response.status) || receipt?.requestId !== id || receipt.targetSha256 !== body.expectedRecommendedSha256)
          throw new Error(unknownOutcome);
      }
      const deadline = Date.now() + (response?.ok ? 120_000 : 15_000);
      while (!signal.aborted && Date.now() < deadline) {
        const state = await readUpdateStatus(target.binding, signal).catch(reason => {
          if (!reason.status || reason.status >= 500) return null;
          throw reason;
        });
        const operation = state?.operation;
        if (state && state.instanceId !== status.instanceId) throw new Error("工作台实例已变化，请重新打开页面。");
        if (operation?.requestId === id) {
          if (operation.phase === "ready" && state.dsh === "ready" && state.runningSha256 === body.expectedRecommendedSha256) {
            location.reload();
            return;
          }
          if (operation.phase === "failed") {
            if (state.dsh === "failed") {
              setRecover(true);
              throw new Error(failedStart);
            }
            if (operation.errorCode === "RELEASE_CHANGED") throw new Error("平台的更新包已变化，请重新打开菜单并确认。");
            throw new Error(state.dsh === "ready" ? "更新未完成，当前工作台仍可使用。" : unknownOutcome);
          }
          if (inProgress(operation.phase)) setPhase(operation.phase);
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error(unknownOutcome);
    } catch (reason) {
      if (!signal.aborted) {
        setError(reason.message || unknownOutcome);
        setPhase(null);
        submitting.current = false;
      }
    }
  };
  const current = update && status.runningSha256.slice(0, 6);
  const next = update && status.recommendedSha256.slice(0, 6);
  return h("dialog", { ref: dialog, onClose, className: "ms-dsh-restart-dialog", "aria-labelledby": heading,
      onCancel: event => { if (busy) event.preventDefault(); } },
    h("strong", { id: heading }, phase === "restarting" ? "正在重启 DSH" : update ? "更新并重启 DSH？" : "重启 DSH"),
    h("p", null, update ? "云端工作台 · Mothership 扩展" : `${target.organizationName} · ${target.name || target.email}`),
    update && h("p", null, h("code", { dir: "ltr", title: status.runningSha256 + " → " + status.recommendedSha256,
      "aria-label": `当前 ${current}，更新到 ${next}` }, current + " → " + next)),
    !error && !busy && status && h("p", null, update ? "重启会中断当前任务。工作台文件和已安装的开发工具会保留。"
      : "重启会中断正在运行的任务。工作台文件会保留，DSH 就绪后将刷新当前页面。"),
    !status && !error && h("p", { role: "status" }, "正在检查 DSH 状态…"),
    phase === "preparing" && h("p", { role: "status" }, "正在准备更新，当前工作台仍可使用…"),
    phase === "restarting" && h("p", { role: "status" }, update
      ? "新版扩展已校验。正在等待 DSH 就绪，完成后会刷新当前页面。"
      : "正在等待 DSH 就绪，完成后会刷新当前页面。"),
    busy && h("div", { className: "ms-dsh-restart-progress", "aria-hidden": true }),
    error && h("p", { role: "alert" }, error),
    !busy && h("div", { className: "ms-dsh-restart-actions" },
      h("button", { type: "button", onClick: () => dialog.current.close() }, error ? "关闭" : "取消"),
      recover && consoleUrl && h("a", { href: new URL("/workbench", consoleUrl).href }, "返回我的工作台"),
      !error && status && h("button", { type: "button", onClick: submit }, update ? "更新并重启" : "确认重启")));
}
