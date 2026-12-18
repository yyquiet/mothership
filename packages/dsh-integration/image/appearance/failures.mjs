import { msg } from "../locale.mjs";
import { dshUpdateOutcomeKey } from "../../contracts.ts";

export const runtimeReasons = {
  DOWNLOAD_FAILED: "runtimeDownloadFailed",
  INTEGRITY_FAILED: "runtimeIntegrityFailed",
  ROLLBACK_FAILED: "runtimeRollbackFailed",
  STOP_FAILED: "runtimeStopFailed",
  START_FAILED: "runtimeStartFailed",
  INTERRUPTED: "runtimeUpdateInterrupted",
  RELEASE_CHANGED: "runtimeReleaseChanged",
  INCOMPATIBLE_BASE: "runtimeIncompatibleBase",
};

export const restartReasons = { WORKBENCH_RESTART_REJECTED: "restartFailed", RESULT_UNKNOWN: "restartCouldNotBeConfirmedReconnectTo" };

export const updateReasons = {
  ...runtimeReasons,
  BUSY: "restartBusy", DSH_STATE: "upgradeLauncherForRestart", INVALID_REQUEST: "invalidUpdateRequest",
  INSTANCE_CHANGED: "workspaceInstanceChangedReopenThisPage", STATE_CHANGED: "workspaceStatusChangedReopenTheMenuTo",
  WORKSPACE_UNAVAILABLE: "workspaceUnavailable", RELAY_UNREACHABLE: "runtimeRelayUnavailable",
};

/** A failed check, an uncertain restart and a rejected update have different recovery steps. */
export function updateFailureKey({ code, status }, stage) {
  if ([401, 403].includes(status)) return "workspaceAccessExpiredOpenTheWorkspaceAgain";
  if (stage === "restart" && status === 503 && Object.hasOwn(restartReasons, code)) return restartReasons[code];
  if (status === 504 && stage === "restart") return "restartRequested";
  if (status !== 500 && typeof code === "string" && Object.hasOwn(updateReasons, code)) return updateReasons[code];
  if (status === 409) return stage === "restart" ? "restartBusy" : "workspaceStatusChangedReopenTheMenuTo";
  if (stage === "check") return "couldNotCheckForDSHUpdatesReopen";
  return stage === "restart" ? "restartFailed" : "updateRejected";
}

/** Keep availability and rollback explicit even when the failed candidate has a more specific reason. */
export function updateOutcome(state, source) {
  const key = dshUpdateOutcomeKey(state, source);
  if (!key) return;
  const code = state.operation?.errorCode;
  if (["runtimeFailedReady", "runtimeRolledBack"].includes(key) && typeof code === "string" && Object.hasOwn(runtimeReasons, code))
    return msg("runtimeFailureWithOutcome", { reason: msg(runtimeReasons[code]), outcome: msg(key) });
  return msg(key);
}
