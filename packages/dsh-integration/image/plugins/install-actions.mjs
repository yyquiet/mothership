import { msg } from "../locale.mjs";
import { createElement as h, useEffect, useState } from "react";
import { newRequestId } from "@mothership/api/client";
import { dshPluginInstallMethod } from "../../contracts.ts";
import { Button, installationStatus } from "./view.mjs";

const phases = {
  get checking() { return msg("recheckingWorkspaceAndVersion"); },
  get downloading() { return msg("downloadingAndVerifyingArtifact"); },
  get prepared() { return msg("recoveryFilesReady"); },
  get disabling() { return msg("disablingPreviousVersion"); },
  get removing() { return msg("replacingPreviousVersion"); },
  get installing() { return msg("installingInDSH"); },
  get staged() { return msg("installedVerifyingAccess"); },
  get activating() { return msg("enablingInDSH"); },
  get uncertain() { return msg("awaitingConfirmationFromDSH"); },
  get restored() { return msg("previousVersionRestored"); },
  get failed() { return msg("operationFailed"); },
  get done() { return msg("workspaceReceiptReceived"); },
};
const reasons = {
  get "stale-operation"() { return msg("permissionsChangedRefreshAndTryAgain"); },
  get "runtime-unavailable"() { return msg("platformUnavailableTryAgainLater"); },
  get "receipt-pending"() { return msg("workspaceActionRecordedRetryToSyncThe"); },
  get "local-changed"() { return msg("localPluginChanged"); },
  get "personal-conflict"() { return msg("aPersonalPluginWithThisNameCannot"); },
  get "native-failed"() { return msg("theNativePluginManagerCouldNotApply"); },
  get "archive-integrity"() { return msg("artifactSizeOrDigestMismatchDownloadIt"); },
  get "outcome-unknown"() { return msg("noResponseFromDSHRetryingWillCheck"); },
  get restored() { return msg("updateFailedPreviousVersionRestored"); },
  get "restore-failed"() { return msg("updateAndRecoveryFailedCheckPermissionsAnd"); },
  get busy() { return msg("anotherPluginOperationIsRunningTryAgain"); },
  get "restart-required"() { return msg("changesArePendingRestartTheWorkspaceManually"); },
  get "reconcile-required"() { return msg("retryTheLastOperationToVerifyIts"); },
};
/** Presents only known Host error categories in member-facing UI. */
export const installationError = (code) => reasons[code] ?? msg("noSuccessReceiptReceivedTryAgain");
/** Describes the observed running state alongside a saved change waiting for restart. */
function resultText(row) {
  if ((row.policy === "denied" || row.manualEnableRequired) && row.observed === "restart-required" && row.running)
    return msg("stillRunningRestartTheWorkspaceManuallyTo");
  if (row.observed === "restart-required")
    return (
      (row.recovering ? msg("changesToRestoreThePreviousVersionHave") : "") +
      (row.running ? msg("thisPluginIsStillRunning") : msg("thisPluginIsNotRunningYet")) +
      msg("restartTheWorkspaceManuallyToApplyChanges")
    );
  return installationStatus(row);
}

/** Keep an interrupted member toggle bound to its observed workspace, version, direction and revocation epoch. */
export function createMemberToggle(invoke) {
  let pending;
  return async (row) => {
    const enabled = row.manualEnableRequired || !row.userEnabled;
    const selection = {
      resourceId: row.resourceId,
      versionId: row.versionId,
      enabled,
      ...(enabled && { enableEpoch: row.enableEpoch === undefined ? 0 : row.enableEpoch }),
    };
    const key = JSON.stringify([row.workspaceId, selection]);
    if (pending?.key !== key) pending = { key, input: { ...selection, operationId: newRequestId() } };
    const operationId = pending.input.operationId;
    try {
      const result = await invoke("toggle", pending.input);
      pending = undefined;
      return result;
    } catch (error) {
      if (error?.error && !["runtime-unavailable", "receipt-pending", "outcome-unknown", "busy"].includes(error.error))
        pending = undefined;
      throw Object.assign(new Error("toggle-failed"), { error: error?.error, status: error?.status, operationId });
    }
  };
}

/** Binds every native call to the verified browser handoff captured for this contribution. */
export function createInstallActions(connection, api) {
  async function invoke(method, input, signal) {
    const binding = api.currentBinding();
    try {
      const result = await connection.rpc.call(
        "/api",
        dshPluginInstallMethod,
        { args: { input: { ...input, binding, method } } },
        signal,
      );
      if (!result.ok) throw Error("native-unavailable");
      if (result.value.error) throw Object.assign(Error(result.value.error), result.value);
      return result.value.ok;
    } catch (error) {
      const status = /: HTTP (401|403)$/.exec(error?.message)?.[1];
      if (status) throw { status: Number(status) };
      throw error;
    }
  }
  const resume = ({ resourceId, operationId }, signal) => invoke("resume", { resourceId, operationId }, signal);
  /** Resume the saved operation without creating another install or changing its target. */
  function Continue({ installation, refresh, label }) {
    const [message, setMessage] = useState(""),
      [busy, setBusy] = useState(false),
      [finished, setFinished] = useState(false),
      [waitingRestart, setWaitingRestart] = useState(false);
    const restart = waitingRestart || installation.observed === "restart-required" || installation.phase === "waiting-restart";
    async function check() {
      if (busy) return;
      setBusy(true);
      try {
        const row = await resume(installation);
        setMessage(() => () => resultText(row));
        setWaitingRestart(row.phase === "waiting-restart");
        setFinished(row.phase !== "waiting-restart");
      } catch (error) {
        setMessage(() => () => installationError(error?.error) + msg("checkWorkspaceOperationID") + installation.operationId);
        setFinished(error?.error === "restored");
      } finally {
        setBusy(false);
      }
    }
    return h(
      "div",
      null,
      message && h("p", { role: "status" }, message()),
      h(
        Button,
        { primary: !!label, disabled: busy, onClick: finished ? refresh : check },
        finished
          ? msg("done")
          : busy
            ? msg("checking")
            : installation.resumable && !restart
              ? label ?? msg("checkLastOperation")
              : msg("checkRestartResult"),
      ),
    );
  }
  function Controls({ installation, refresh, recoveryOnly = false }) {
    const [memberToggle] = useState(() => createMemberToggle(invoke));
    const [row, setRow] = useState(installation),
      [error, setError] = useState(""),
      [busy, setBusy] = useState(false);
    useEffect(() => {
      setRow(installation);
      setError("");
    }, [installation]);
    async function toggle() {
      if (busy) return;
      setBusy(true);
      setError("");
      try {
        setRow(await memberToggle(row));
        void refresh();
      } catch (e) {
        setError(() => () => installationError(e.error) + msg("togglePluginOperationID") + e.operationId);
      } finally {
        setBusy(false);
      }
    }
    return h(
      "div",
      null,
      (error || row.observed === "restart-required") && h("p", { role: "status" }, error ? error() : resultText(row)),
      row.manualEnableRequired &&
        row.observed === "disabled" &&
        row.policy === "allowed" &&
        h("p", { role: "status" }, msg("accessRestoredThePluginRemainsDisabledUntil")),
      row.policy === "denied" &&
        row.native?.application === "overridden" &&
        row.observed !== "disabled" &&
        h("p", { role: "status" }, msg("aHigherPriorityDSHSettingIsStill")),
      row.phase === "waiting-restart" || (row.recovering && row.phase !== "failed")
        ? h(Continue, { installation: row, refresh })
        : row.policy !== "denied" &&
            (!recoveryOnly || row.manualEnableRequired) &&
            row.observed !== "restart-required" &&
            h(
              Button,
              { onClick: toggle, disabled: busy },
              busy ? msg("waitingForReceipt") : recoveryOnly ? msg("confirmReactivation") : row.userEnabled && !row.manualEnableRequired ? msg("disableEnterprisePlugin") : msg("enableEnterprisePlugin"),
            ),
    );
  }
  return {
    Controls,
    Continue,
    resume,
    observations: (signal) => invoke("observations", {}, signal),
    inventory: (signal) => invoke("inventory", {}, signal),
    async resolveManaged(pkg, signal) {
      // Native installed details may be the first tab opened after the handoff.
      await api.installed(signal);
      return invoke("resolve", { name: pkg.name }, signal);
    },
    async install(input, signal, onProgress) {
      let timer,
        checking = false;
      const status = async () => {
        if (checking) return;
        checking = true;
        try {
          const row = await invoke("status", input, signal);
          if (row && !signal.aborted) onProgress?.(phases[row.phase], () => phases[row.phase]);
        } catch {
          /* The mutation's final receipt settles this dialog. */
        } finally {
          checking = false;
        }
      };
      if (onProgress) timer = setInterval(status, 700);
      try {
        return await invoke("install", input, signal);
      } finally {
        clearInterval(timer);
      }
    },
  };
}
export { resultText };
