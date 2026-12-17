import { msg } from "../locale.mjs";
import { createElement as h, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { dshResourceBindingHeader, dshUpdateAvailable, dshUpdateInProgress, dshUpdateOutcomeKey, dshWorkbenchRestartPath, dshWorkbenchUpdatePath } from "../../contracts.ts";
import { apiData, apiError } from "../api.mjs";

function dshUpdateOutcome(status, source) {
  const key = dshUpdateOutcomeKey(status, source);
  return key && msg(key);
}

const unknownOutcome = () => msg("restartCouldNotBeConfirmedReconnectTo");
const recoveryGuide = () => msg("checkAndStartItAgainInMy");

// Keep an error description live when the user changes language in another tab.
function problem(render, status) {
  return Object.assign(new Error("Workspace operation failed"), { render, status });
}

async function failureMessage(response, restarting = false) {
  const code = apiError(await response.json().catch(() => null), response)?.code;
  const key = {
    BUSY: "restartBusy", DSH_STATE: "upgradeLauncherForRestart", INVALID_REQUEST: "invalidUpdateRequest",
    RELEASE_CHANGED: "runtimeReleaseChanged", INSTANCE_CHANGED: "workspaceInstanceChangedReopenThisPage",
    INCOMPATIBLE_BASE: "runtimeIncompatibleBase", STATE_CHANGED: "workspaceStatusChangedReopenTheMenuTo",
    WORKSPACE_UNAVAILABLE: "workspaceAccessExpiredOpenTheWorkspaceAgain",
  }[code] ?? ([401, 403].includes(response.status) ? "workspaceAccessExpiredOpenTheWorkspaceAgain"
    : response.status === 409 ? (restarting ? "restartBusy" : "workspaceStatusChangedReopenTheMenuTo")
    : response.status === 504 ? "restartRequested" : restarting ? "restartFailed" : "invalidUpdateRequest");
  return problem(() => msg(key), response.status);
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
  if (!response.ok) {
    throw problem(() => [401, 403].includes(response.status)
      ? msg("workspaceAccessExpiredOpenTheWorkspaceAgain") : msg("couldNotCheckForDSHUpdatesReopen"), response.status);
  }
  const status = await boundResult(response, binding);
  if (local && status === null) return null;
  if (!status?.instanceId || !status.recommendedSha256 || typeof status.compatible !== "boolean")
    throw problem(() => msg("couldNotReadTheDSHUpdateStatus"), 409);
  return status;
}

/** Pins both the restart confirmation and the observed result to the member's exact instance. */
export function RestartDialog({ target, consoleUrl, onClose }) {
  const dialog = useRef(null), observation = useRef(null), submitting = useRef(false);
  const heading = useId();
  const source = target.workbench?.source;
  const local = source === "local";
  const [status, setStatus] = useState();
  const [phase, setPhase] = useState(null);
  const [error, setError] = useState("");
  const [recover, setRecover] = useState(false);
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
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
    void check();
    return () => controller.abort();
  }, [target, local, source]);

  const busy = !!phase;
  const ready = status !== undefined;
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
        const response = await boundRequest(dshWorkbenchRestartPath, target.binding, signal, "POST", undefined, 60_000);
        if (!response.ok) throw await failureMessage(response, true);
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
            if (operation.errorCode === "RELEASE_CHANGED") throw problem(() => msg("theAvailableUpdateChangedReopenTheMenu"));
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
    h("p", null, update ? packageLabel : `${target.organizationName} · ${target.name || target.email}`),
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
    error && h("p", { role: "alert" }, error()),
    !busy && h("div", { className: "ms-dsh-restart-actions" },
      h("button", { type: "button", onClick: () => dialog.current.close() }, error ? msg("close") : msg("cancel")),
      recover && consoleUrl && h("a", { href: new URL("/workbench", consoleUrl).href }, msg("returnToMyWorkspace")),
      !error && ready && h("button", { type: "button", onClick: submit }, update ? msg("updateAndRestart") : msg("confirmRestart"))));
}
