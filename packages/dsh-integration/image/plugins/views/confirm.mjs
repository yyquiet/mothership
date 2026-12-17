import { pluginFeedback } from "../feedback.mjs";
import { msg, displayLocale } from "../../locale.mjs";
import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import { newRequestId } from "@mothership/api/client";
import { installationError, resultText } from "../install-actions.mjs";
import { Button, Dialog } from "../view.mjs";

/** Only a current native observation can identify the installed version for an update decision. */
export function installedVersion(report) {
  return report?.source === "host" && (report.ownership === "managed" || report.ownership === "reconfirm" ||
    (report.ownership === undefined && ["running", "disabled", "restart-required"].includes(report.observed)))
    ? (report.versionId ?? null)
    : null;
}

/** Rechecks the reviewed target and invalidates rejected views before any managed Host dispatch. */
export async function installVersion({ api, actions, state, row, installed, operationId, signal, onDispatch, onProgress }) {
  try {
    const readSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    const fresh = await api.version(row.resourceId, row.versionId, readSignal);
    readSignal.throwIfAborted();
    if (!fresh.current || fresh.definition.sha256 !== row.definition.sha256) throw { status: 404 };
  } catch (error) {
    if (!signal.aborted) {
      if (error?.status === 401 || error?.status === 403) state.reset(true);
      else if (error?.status === 404) state.removeCatalogVersion(row);
    }
    throw error;
  }
  signal.throwIfAborted();
  if (state.getSnapshot().denied) throw { status: 401 };
  onDispatch?.();
  try {
    return await actions.install(
      {
        resourceId: row.resourceId, versionId: row.versionId, sha256: row.definition.sha256, operationId,
        ...(installed?.ownership === "reconfirm" && { reconfirmIdentity: installed.nativeIdentity }),
      },
      signal,
      onProgress,
    );
  } catch (error) {
    if (!signal.aborted && [401, 403].includes(error?.status)) state.reset(true);
    throw error;
  }
}

/** Shows reviewed package contents and the workspace receipt's exact previous version, if history still identifies it. */
export function InstallFacts({ row, installed, versions, loading }) {
  const oldId = installedVersion(installed);
  const old = oldId && versions?.find((v) => v.resourceId === row.resourceId && v.versionId === oldId);
  const bundled = row.definition.bundledDependencies;
  return h(
    "div",
    null,
    h("strong", null, row.name),
    h("p", { className: "mp-package" }, row.packageName),
    h(
      "dl",
      { className: "mp-install-facts" },
      h("dt", null, oldId ? msg("versionChange") : msg("installVersion")),
      h(
        "dd",
        null,
        oldId ? (loading ? msg("loadingPreviousVersion") : old ? "v" + old.packageVersion : msg("unknownPreviousVersion")) + " → " : "",
        "v" + row.packageVersion,
      ),
      h("dt", null, msg("organizationScope")),
      h("dd", null, msg("currentWorkspaceOrganization")),
      h("dt", null, msg("publishedBy")),
      h("dd", null, msg("enterprisePluginCenterApproved")),
      h("dt", null, msg("offlineRuntimeDependencies")),
      h(
        "dd",
        null,
        bundled.length
          ? msg("bundled") + bundled.map((dep) => dep.name + "@" + dep.version).join(displayLocale().startsWith("zh") ? "、" : ", ")
          : msg("noBundledThirdPartyDependencies"),
      ),
    ),
    h("p", null, msg("accessAndArtifactDigestAreVerifiedAgain")),
    installed?.ownership === "reconfirm" && h("p", null, msg("reconfirmEnterpriseArchive")),
    oldId && h("p", null, msg("updatesPreserveSettingsAndUserDataIf")),
  );
}

/** Only dispatches the managed operation after confirmation of the selected immutable version. */
export function InstallConfirm({ api, actions, state, snapshot, row, installed, versions, close, done }) {
  const [phase, setPhase] = useState("idle");
  const [message, setMessage] = useState("");
  const [operationId, setOperationId] = useState(newRequestId);
  const active = useRef(null);
  const oldId = installedVersion(installed);
  useLayoutEffect(() => {
    if (!oldId || versions) return;
    void state.read("installHistory", (signal) => api.history(row.resourceId, signal));
    return () => state.clear("installHistory");
  }, [state, api, row.resourceId, oldId, versions]);
  useLayoutEffect(() => () => active.current?.abort(), []);
  async function commit() {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setPhase("checking");
    let dispatched = false;
    let stage = () => msg("verifyVersion");
    try {
      const result = await installVersion({
        api,
        actions,
        state,
        row,
        installed,
        operationId,
        signal: request.signal,
        onDispatch: () => {
          dispatched = true;
          stage = () => msg("awaitingWorkspaceReceipt");
          setMessage(() => () => msg("waitingForWorkspaceReceipt"));
          setPhase("dispatch");
        },
        onProgress: (text, format) => {
          if (text && !request.signal.aborted) {
            stage = format ?? (() => text);
            setMessage(() => stage);
          }
        },
      });
      if (!request.signal.aborted) {
        if (result?.observed) {
          setMessage(() => () => resultText(result));
          setPhase("complete");
        } else done();
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setMessage(() => () => dispatched
          ? installationError(error?.error) + " " + stage() + msg("operationID") + operationId
          : pluginFeedback(error, "pluginVersionCheckFailed"));
        setPhase("error");
        if (error?.terminal === true || error?.error === "restored" || error?.error === "restore-failed")
          setOperationId(newRequestId());
      }
    } finally {
      active.current = null;
    }
  }
  const loadingHistory = Boolean(
    oldId && !versions && (!snapshot.installHistory || snapshot.installHistory.status === "loading"),
  );
  const pending = phase === "checking" || phase === "dispatch";
  // A failed dispatch may have persisted a resumable checkpoint. Refresh it when leaving the dialog.
  const dismiss = phase === "error" || phase === "complete" ? done : close;
  return h(
    Dialog,
    {
      title: oldId ? msg("confirmPluginUpdate") : msg("installInThisWorkspace"),
      close: dismiss,
      confirm: true,
      busy: pending,
      footer:
        phase === "complete"
          ? h(Button, { onClick: done, primary: true }, msg("done"))
          : [
              h(Button, { key: "cancel", onClick: dismiss, disabled: pending }, msg("cancel")),
              h(
                Button,
                { key: "submit", onClick: commit, primary: true, disabled: pending || loadingHistory },
                phase === "error" ? msg("retry") : oldId ? msg("confirmUpdate") : msg("confirmInstallation"),
              ),
            ],
    },
    h(InstallFacts, {
      row,
      installed,
      versions: versions ?? snapshot.installHistory?.data,
      loading: loadingHistory,
    }),
    phase !== "idle" && h("div", { role: "status" }, phase === "checking" ? msg("recheckingVersion") : message && message()),
  );
}
