import { msg } from "../locale.mjs";
import { createElement as h, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { dshResourceBindingHeader, dshUpdateAvailable, dshUpdateInProgress, dshWorkbenchRestartPath, dshWorkbenchUpdatePath } from "../../contracts.ts";
import { apiData, gatewayFailure } from "../api.mjs";
import { failureDetails } from "../failure-view.mjs";
import { updateFailureKey, updateOutcome as dshUpdateOutcome, restartReasons, updateReasons } from "./failures.mjs";

const unknownOutcome = () => msg(restartReasons.RESULT_UNKNOWN);
const recoveryGuide = () => msg("checkAndStartItAgainInMy");

// Keep an error description live when the user changes language in another tab.
function problem(render, status) {
  return Object.assign(new Error("Workspace operation failed"), { render, status });
}

async function failureMessage(response, stage = "update") {
  const failure = await gatewayFailure(response);
  const key = updateFailureKey(failure, stage);
  const known = updateReasons[failure.code] === key || restartReasons[failure.code] === key;
  return problem(() => h("div", null,
    msg(key),
    failureDetails(failure, known ? failure.code : undefined),
  ), response.status);
}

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
    throw problem(() => msg("workspaceIdentityChangedReopenThisPage"), 401);
  try { return apiData(await response.json(), response); }
  catch { throw problem(() => msg("couldNotReadTheWorkspaceResponseReopen")); }
}

async function readUpdateStatus(binding, signal, local) {
  const response = await boundRequest(dshWorkbenchUpdatePath, binding, signal);
  if (!response.ok) throw await failureMessage(response, "check");
  const status = await boundResult(response, binding);
  if (local && status === null) return null;
  const digest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  if (typeof status?.instanceId !== "string" || !status.instanceId || !digest(status.recommendedSha256) ||
      status.runningSha256 !== null && !digest(status.runningSha256) || typeof status.compatible !== "boolean" ||
      !["ready", "starting", "failed"].includes(status.dsh))
    throw problem(() => msg("couldNotReadTheDSHUpdateStatus"), 409);
  return status;
}

// 只翻译阶段和说明，插件名称、目标版本来自此次确认绑定的已授权清单。
const pluginReasons = {
  enable: "pluginRestartEnable",
  update: "pluginRestartUpdate",
  stop: "pluginRestartStop",
  unavailable: "pluginRestartUnavailable",
  continue: "pluginRestartContinue",
  restore: "pluginRestartRestore",
};
function PluginChanges({ plugins }) {
  return h("ul", { className: "ms-dsh-restart-plugins", tabIndex: 0, "aria-label": msg("pluginRestartChanges") },
    plugins.map(({ id, name, version, activeVersion, reason }) => h("li", { key: id },
      h("div", null, h("strong", null, h("bdi", null, name)), h("span", { dir: "ltr" }, "v", version)),
      h("div", null, msg(pluginReasons[reason], { v0: activeVersion })))));
}

/** Pins both the restart confirmation and the observed result to the member's exact instance. */
export function RestartDialog({ target, consoleUrl, onClose, verifyPlugins }) {
  const dialog = useRef(null), observation = useRef(null), submitting = useRef(false);
  const heading = useId();
  const source = target.workbench?.source;
  const local = source === "local";
  const [status, setStatus] = useState();
  const [phase, setPhase] = useState(null);
  const [error, setError] = useState("");
  const [recover, setRecover] = useState(false);
  const cancel = useRef(null);
  useLayoutEffect(() => {
    dialog.current.showModal();
    // 原生对话框先聚焦可滚动的插件列表，打开后将键盘焦点放回非破坏性操作。
    cancel.current?.focus();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    observation.current = controller;
    async function check() {
      try {
        const state = await readUpdateStatus(target.binding, controller.signal, local);
        if (controller.signal.aborted) return;
        setStatus(state);
        // Older launchers and deployments without a release have no update metadata.
        if (state === null) return;
        if (dshUpdateInProgress(state.operation?.phase) || state.dsh === "starting") {
          setError(() => () => state.operation?.phase === "rollingBack" ? msg("revertingToThePreviousRuntimePleaseWait") : msg("dshIsStartingOrRestartingPleaseWait"));
        } else if (!state.compatible && !(local && state.dsh === "ready")) {
          // A local launcher can still restart its current package without switching the base.
          setError(() => () => dshUpdateOutcome(state, source));
        } else if (state.dsh === "failed") {
          setRecover(true);
          setError(() => () => dshUpdateOutcome(state, source) + recoveryGuide());
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(() => reason.render ?? (() => msg("couldNotCheckForDSHUpdatesReopen")));
      }
    }
    // 插件提示只重启当前 DSH，不检查或切换工作台运行包。
    if (!verifyPlugins) void check();
    return () => controller.abort();
  }, [target, local, source, verifyPlugins]);

  const busy = !!phase;
  const ready = !!verifyPlugins || status !== undefined;
  const outcome = status === null ? msg("remoteUpdatesAreUnavailableIfYourLauncher")
    : status && dshUpdateOutcome(status, source);
  const update = dshUpdateAvailable(status);
  const packageLabel = local ? msg("localWorkspaceRuntime") : msg("cloudWorkspaceRuntime");
  const submit = async () => {
    if (submitting.current || !ready || !target.binding) return;
    submitting.current = true;
    const { signal } = observation.current;
    setPhase(update ? "preparing" : "restarting");
    try {
      if (!update) {
        if (verifyPlugins) {
          const pending = await verifyPlugins(signal).catch(() => { throw problem(() => msg("pluginRestartCheckFailed")); });
          if (!pending) throw problem(() => msg("pluginRestartNoLongerNeeded"));
        }
        const response = await boundRequest(dshWorkbenchRestartPath, target.binding, signal, "POST", undefined, 60_000);
        if (!response.ok) throw await failureMessage(response, "restart");
        if (response.status !== 200 || await boundResult(response, target.binding) !== null) throw problem(() => unknownOutcome());
        location.reload();
        return;
      }
      const id = requestId();
      const body = { requestId: id, expectedInstanceId: status.instanceId,
        expectedRunningSha256: status.runningSha256, expectedRecommendedSha256: status.recommendedSha256 };
      // A lost response can still have accepted the request. Observe it through GET and never replay the write.
      const response = await boundRequest(dshWorkbenchUpdatePath, target.binding, signal, "POST", body, 10_000).catch(() => null);
      if (response && response.status < 500 && !response.ok) throw await failureMessage(response);
      if (response?.ok) {
        const receipt = await boundResult(response, target.binding);
        if (![200, 202].includes(response.status) || receipt?.requestId !== id || receipt.targetSha256 !== body.expectedRecommendedSha256)
          throw problem(() => unknownOutcome());
      }
      // Allow a full download, preflight and both candidate and fallback startup windows.
      const deadline = Date.now() + 240_000;
      while (!signal.aborted && Date.now() < deadline) {
        const state = await readUpdateStatus(target.binding, signal, local).catch(reason => {
          if (!reason.status || reason.status >= 500) return null;
          throw reason;
        });
        const operation = state?.operation;
        if (state && state.instanceId !== status.instanceId) throw problem(() => msg("workspaceInstanceChangedReopenThisPage"));
        if (operation?.requestId === id) {
          if (operation.targetSha256 !== body.expectedRecommendedSha256) throw problem(() => unknownOutcome());
          if (operation.phase === "ready" && state.dsh === "ready" && state.runningSha256 === body.expectedRecommendedSha256) {
            location.reload();
            return;
          }
          if (state.dsh === "failed" && !dshUpdateInProgress(operation.phase)) {
            setRecover(true);
            throw problem(() => dshUpdateOutcome(state, source) + recoveryGuide());
          }
          if (operation.phase === "failed" || operation.phase === "rolledBack") {
            throw problem(() => dshUpdateOutcome(state, source) || unknownOutcome());
          }
          if (dshUpdateInProgress(operation.phase)) setPhase(operation.phase);
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw problem(() => unknownOutcome());
    } catch (reason) {
      if (!signal.aborted) {
        setError(() => reason.render ?? unknownOutcome);
        setPhase(null);
        submitting.current = false;
      }
    }
  };
  const current = update && status.runningSha256.slice(0, 6);
  const next = update && status.recommendedSha256.slice(0, 6);
  return h("dialog", { ref: dialog, onClose, className: "ms-dsh-restart-dialog", "aria-labelledby": heading,
      onCancel: event => { if (busy) event.preventDefault(); } },
    h("strong", { id: heading }, phase === "restarting" ? msg("restartingDSH") : update ? msg("updateAndRestartDSH") : msg("restartDSH")),
    (!verifyPlugins || (!busy && !error)) && h("p", null, verifyPlugins ? msg("pluginRestartPrompt") : update ? packageLabel : `${target.organizationName} · ${target.name || target.email}`),
    verifyPlugins && !error && !busy && h(PluginChanges, { plugins: target.plugins }),
    update && h("p", null, h("code", { dir: "ltr", title: status.runningSha256 + " → " + status.recommendedSha256,
      "aria-label": msg("currentVersionUpdatingTo", { v0: current, v1: next }) }, current + " → " + next)),
    !busy && !error && outcome && h("p", { role: "status" }, outcome),
    !error && !busy && ready && h("p", null, update ? msg("runtimeWarning")
      : msg("restartingInterruptsRunningTasksYourFilesWill")),
    !ready && !error && h("p", { role: "status" }, msg("checkingDSHStatus")),
    phase === "preparing" && h("p", { role: "status" }, msg("preparingTheUpdateYouCanStillUse")),
    phase === "restarting" && h("p", { role: "status" }, update
      ? msg("switchingRuntimesTheConnectionWillDropBriefly")
      : msg("waitingForDSHThisPageWillRefresh")),
    phase === "rollingBack" && h("p", { role: "status" }, msg("revertingToThePreviousRuntimeAndWaiting")),
    busy && h("div", { className: "ms-dsh-restart-progress", "aria-hidden": true }),
    error && h("div", { role: "alert", style: { overflowWrap: "anywhere" } }, error()),
    !busy && h("div", { className: "ms-dsh-restart-actions" },
      h("button", { type: "button", ref: verifyPlugins ? cancel : null, onClick: () => dialog.current.close() }, error ? msg("close") : msg("cancel")),
      recover && consoleUrl && h("a", { href: new URL("/workbench", consoleUrl).href }, msg("returnToMyWorkspace")),
      !error && ready && h("button", { type: "button", onClick: submit }, update ? msg("updateAndRestart") : msg("confirmRestart"))));
}
