import { msg, displayLocale, subscribeLocale } from "../../locale.mjs";
import { useSyncExternalStore, createElement as h, useCallback, useLayoutEffect, useState } from "react";
import { isPluginUpgrade } from "@mothership/plugins/version";
import { ResourceIcon } from "../../resources/view.mjs";
import { Button, Dialog, Empty, Feedback, installationStatus, pluginDate, reasonLabel, runtimeStatus, useMarketView } from "../view.mjs";

import { InstallConfirm, installedVersion } from "./confirm.mjs";
import { installationError } from "../install-actions.mjs";

function dshVersionLabel(definition, compact = false) {
  const prefix = definition.dshRangeInferred ? msg("inspectionTarget") + " " : msg(compact ? "compatibleDSH2" : "compatibleDSH");
  return prefix + definition.dshRange;
}

/** Enterprise receipts identify managed ownership; only the native inventory decides package presence. */
function localInstallation(row, inventory, listing, report, observationStatus) {
  const forced = report?.forceInstall ?? row.forceInstall;
  const failure = forced && ["failed", "restored"].includes(report?.phase) && installationError(report.reason);
  if (inventory?.status !== "ready" || inventory.data?.listing !== listing)
    return { badge: "statusUnconfirmed2", hint: failure, label: inventory?.status === "error" ? msg("couldNotReadLocalInstallationStatusRefresh") : msg("loadingLocalInstallationStatus") };
  const local = inventory.data.items.find(pkg => pkg.packageName === row.packageName);
  if (!local) return { badge: failure ? "pluginInstallFailed" : "notInstalled", label: msg(forced && !failure ? "pendingForcedInstall" : "notInstalled"), hint: failure, canInstall: !forced && !report?.resumable };
  const managed = local.nativeIdentity && report?.nativeIdentity === local.nativeIdentity && installedVersion(report) &&
    report.packageName === local.packageName && report.packageVersion === local.packageVersion ? report : null;
  const update = managed && managed.versionId !== row.versionId && isPluginUpgrade(local.packageVersion, row.packageVersion) &&
    !managed.resumable && managed.observed !== "restart-required";
  // 企业安装回执和本地运行状态是两件事。同名个人包仍归成员管理，不能据此把企业安装标成成功。
  let hint = local.runningVia?.length ? msg("usedBy") + local.runningVia.join(displayLocale().startsWith("zh") ? "、" : ", ") : null;
  if (failure) hint = failure;
  else if (forced && managed?.ownership === "managed")
    hint = msg(managed.observed === "restart-required" ? "changesArePendingRestartTheWorkspaceManually" : "forcedPluginHint");
  else if (managed?.ownership === "reconfirm") hint = msg("enterpriseRecordChanged");
  else if (!managed && !hint) {
    if (observationStatus === "loading") hint = msg("checkingEnterpriseRecord");
    else if (observationStatus === "error" || observationStatus === "unavailable") hint = msg("enterpriseRecordUnavailable");
    else hint = msg("manageThisPluginUnderInstalled");
  }
  const status = managed ? installationStatus({ ...managed, ...local, nativeEnabled: local.enabled,
    observed: managed.observed === "restart-required" ? "restart-required" : local.observed }) : runtimeStatus(local);
  return {
    badge: failure && !managed ? "pluginInstallFailed" : forced && managed?.ownership === "managed" ? "defaultInstall" : update ? "upgradeAvailable" : "installed",
    label: msg("local") + (local.packageVersion ? "v" + local.packageVersion : msg("versionUnconfirmed")) + " · " + status,
    managed,
    canInstall: !forced && !!update,
    canUninstall: !forced && managed?.ownership === "managed" && (!managed.resumable || managed.observed === "restart-required"),
    hint,
  };
}

function Uninstall({ name, installation, actions, refresh, onDenied }) {
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const close = () => { setTarget(null); setError(null); };
  async function confirm() {
    setBusy(true);
    try {
      await actions.uninstall(target);
      close();
      refresh();
    } catch (failure) {
      if ([401, 403].includes(failure.status)) onDenied(failure);
      else setError(failure.error ?? "operation-failed");
    } finally { setBusy(false); }
  }
  return h("div", null, h(Button, { onClick: () => setTarget(installation) }, msg("uninstallPlugin")),
    target && h(Dialog, { confirm: true, busy, close, title: msg("uninstallPlugin"),
      footer: [h(Button, { key: "cancel", disabled: busy, onClick: close }, msg("cancel")),
        h(Button, { key: "uninstall", disabled: busy, primary: true, onClick: confirm }, msg("uninstallPlugin"))] },
    h("p", null, msg("uninstallPluginConfirm", { name })), error && h("p", { role: "alert" }, installationError(error))));
}

function Detail({ api, state, snapshot, item, selected, setSelected, position, local, actions, close, refresh }) {
  const installed = local.managed;
  const [confirm, setConfirm] = useState(null);
  const history = snapshot.history;
  const selectedMeta = history?.data?.find((row) => row.versionId === selected);
  const exact = snapshot.detail?.data;
  const canInstall =
    actions?.install &&
    exact?.current &&
    exact.versionId === selected &&
    selectedMeta?.reason === "allowed" &&
    local.canInstall &&
    installedVersion(installed) !== selected;
  const load = (version) => {
    state.clear("detail");
    setSelected(version.versionId);
    if (version.reason === "allowed")
      void state.read("detail", (signal) => api.version(item.resourceId, version.versionId, signal));
  };
  const readHistory = () => state.read("history", (signal) => api.history(item.resourceId, signal));
  useLayoutEffect(() => {
    void readHistory();
  }, [item.resourceId]);
  useLayoutEffect(() => {
    if (selectedMeta?.reason === "allowed")
      void state.read("detail", (signal) => api.version(item.resourceId, selected, signal));
    return () => state.clear("detail");
  }, [selectedMeta, selected]);
  return h(
    Dialog,
    {
      title: item.name,
      restorePosition: history?.status === "ready" && (selectedMeta?.reason !== "allowed" || exact) ? position : undefined,
      close,
      footer:
        canInstall &&
        h(
          Button,
          { primary: true, onClick: () => setConfirm({ row: exact, installed }) },
          (installedVersion(installed) ? msg("updateTo") : msg("install")) + " v" + exact.packageVersion,
        ),
    },
    h("p", { className: "mp-package" }, item.packageName),
    h("p", null, msg("localInstallation"), local.label),
    local.hint && h("p", null, local.hint),
    h("p", null, msg("scopeCurrentWorkspaceOrganization")),
    h("h3", null, msg("versionHistory")),
    history?.status !== "ready"
      ? h(Feedback, { result: history, retry: readHistory })
      : h(
          "div",
          { className: "mp-history" },
          history.data.map((version) =>
            h(
              "article",
              { key: version.versionId },
              h(
                Button,
                { onClick: () => setSelected(version.versionId), "aria-pressed": selected === version.versionId },
                "v" + version.packageVersion,
              ),
              h("span", null, version.current ? msg("currentRelease2") : "", reasonLabel[version.reason]),
              h("p", null, version.notes || msg("noReleaseNotes")),
            ),
          ),
        ),
    selectedMeta &&
      (selectedMeta.reason !== "allowed"
        ? h("p", { role: "status" }, reasonLabel[selectedMeta.reason])
        : exact?.versionId === selected
          ? h(
              "section",
              null,
              h("h3", null, msg("versionDetails")),
              h("p", null, exact.definition.description),
              h("p", null, dshVersionLabel(exact.definition)),
              h("p", null, msg("published2"), pluginDate(exact.publishedAt)),
            )
          : h(Feedback, { result: snapshot.detail, retry: () => load(selectedMeta) })),
    confirm &&
      h(InstallConfirm, {
        api,
        actions,
        row: confirm.row,
        state,
        snapshot,
        installed: confirm.installed,
        versions: history.data,
        close: () => setConfirm(false),
        done: refresh,
      }),
  );
}

/** The enterprise tab matches catalog roots against native packages; component presence never implies Bundle presence. */
export function Catalog({ api, connection, actions }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const load = useCallback(
    async (signal) => {
      return { rows: await api.catalog(signal), receipts: [] };
    },
    [api],
  );
  const { state, snapshot, section, position, onDenied } = useMarketView(connection, load);
  const listing = snapshot.list?.data;
  useLayoutEffect(() => {
    if (!listing || !actions?.inventory) return;
    const read = (background = false) => state.read("inventory", async signal => {
      const items = await actions.inventory(signal);
      if (!Array.isArray(items)) throw Error("Invalid native inventory");
      return { listing, items };
    }, background);
    void read();
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot()) void read(true);
    }, 5000);
    return () => { clearInterval(timer); state.clear("inventory"); };
  }, [listing, actions, connection, state]);
  // A slow native profile must not consume the platform catalog's independent read deadline.
  useLayoutEffect(() => {
    if (!listing || !actions?.observations) return;
    const read = (background = false) => state.read("observations", async (signal) => {
      const live = await actions.observations(signal);
      if (!Array.isArray(live)) throw Error("Invalid workspace observations");
      const ids = new Set(live.map((row) => row.resourceId));
      const missing = listing.receipts
        .filter((row) => !ids.has(row.resourceId))
        .map((row) => ({ ...row, fresh: false, policy: "unknown", observed: "unknown" }));
      return { listing, receipts: [...live, ...missing] };
    }, background);
    void read();
    // 账本会随默认安装和自动更新变化，与原生清单按同一频率刷新。
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot()) void read(true);
    }, 5000);
    return () => { clearInterval(timer); state.clear("observations"); };
  }, [listing, actions, connection, state]);
  useLayoutEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot())
        void state.read("list", load, true);
    }, 60000);
    return () => clearInterval(timer);
  }, [connection, state, load]);
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState(null);
  const item = listing?.rows.find(row => row.resourceId === selection?.resourceId && row.versionId === selection?.versionId);
  const [installTarget, setInstallTarget] = useState(null);
  const result = snapshot.list;
  const close = () => {
    setInstallTarget(null);
    position.current = null;
    setSelection(null);
    state.clear("history");
    state.clear("detail");
  };
  const refresh = () => {
    close();
    void state.read("list", load);
  };
  // Only a visibility refresh may carry a read-only selection across a discarded list.
  useLayoutEffect(() => {
    const live = (target) =>
      result?.data?.rows.some((row) => row.resourceId === target?.resourceId && row.versionId === target?.versionId);
    if (result?.status === "ready" || !position.current) setSelection(target => live(target) ? target : null);
    setInstallTarget((target) => (live(target?.row) ? target : null));
  }, [result]);
  if (result?.status !== "ready")
    return h(
      "section",
      { className: "ms-plugin-market", ref: section },
      h(Feedback, { denied: snapshot.denied, result, retry: refresh }),
    );
  const rows = result.data.rows.filter((row) =>
    [row.name, row.packageName, row.definition.description].some((s) =>
      s.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  const observed = snapshot.observations?.data;
  const receipts = observed?.listing === listing ? observed.receipts : listing.receipts;
  const waiting = receipts.filter((r) => r.source === "host" && !r.forceInstall && (r.resumable || r.observed === "restart-required"));
  const catalogIds = new Set(listing.rows.map(row => row.resourceId));
  const onCard = new Map(waiting
    .filter(r => r.resumable && r.observed !== "restart-required" && r.resumeAction && catalogIds.has(r.resourceId))
    .map(r => [r.resourceId, r]));
  const receipt = (id) => receipts.find((row) => row.resourceId === id);
  const local = row => localInstallation(row, snapshot.inventory, listing, receipt(row.resourceId), snapshot.observations?.status);
  return h(
    "section",
    { className: "ms-plugin-market", ref: section },
    h(
      "div",
      { className: "mp-tools mp-toolbar" },
      h(
        "label",
        null,
        h(ResourceIcon, { name: "search", size: 16 }),
        h("input", {
          type: "search",
          "aria-label": msg("searchEnterprisePlugins"),
          placeholder: msg("searchEnterprisePlugins"),
          value: search,
          onChange: (event) => setSearch(event.target.value),
        }),
      ),
      h("span", null, rows.length, msg(rows.length === 1 ? "oneAvailablePlugin" : "availablePlugins")),
      h(Button, { onClick: refresh }, msg("refresh")),
    ),
    h(
      "div",
      { className: "mp-cards" },
      rows.map((row) => {
        const installation = local(row);
        const pending = onCard.get(row.resourceId);
        return h(
          "article",
          { key: row.resourceId, className: "mp-card mp-catalog-card" },
          h(
            "div",
            { className: "mp-heading" },
            h("span", { className: "mp-icon" }, h(ResourceIcon, { name: "layers", size: 25 })),
            h("div", null, h("h3", null, row.name), h("div", { className: "mp-package" }, row.packageName)),
            h("span", { className: "mp-tag" + (installation.badge === "upgradeAvailable" || installation.badge === "pluginInstallFailed"
              ? " mp-tag-warning" : installation.badge === "installed" ? " mp-tag-success" : "") }, msg(installation.badge)),
          ),
          h("p", { className: "mp-description" }, row.definition.description),
          h("div", { className: "mp-meta" }, h("span", null, "v", row.packageVersion), h("span", null, dshVersionLabel(row.definition, true))),
          h("p", { className: "mp-receipt" }, pending
            ? pending.resumeAction === "install" ? msg("incompleteInstall") : msg("incompleteUpdate")
            : installation.label),
          installation.hint && h("p", { className: "mp-receipt" }, installation.hint),
          h(
            "div",
            { className: "mp-foot" },
            h(Button, { link: true, onClick: () => {
              position.current = null;
              setSelection({ resourceId: row.resourceId, versionId: row.versionId, selected: row.versionId });
            } }, msg("viewDetails")),
            actions?.uninstall && installation.canUninstall && h(Uninstall, {
              name: row.name, installation: installation.managed, actions, refresh, onDenied,
            }),
            pending && actions?.Continue && h(actions.Continue, {
              key: state.generation + ":" + pending.operationId, installation: pending, refresh, onDenied,
              label: pending.resumeAction === "install" ? msg("continueInstall") : msg("continueUpdate"),
            }),
            actions?.install &&
              installation.canInstall &&
              h(
                Button,
                { primary: true, onClick: () => setInstallTarget({ row, installed: installation.managed }) },
                installation.managed ? msg("updateTo") + " v" + row.packageVersion : msg("install"),
              ),
          ),
        );
      }),
    ),
    actions?.Continue &&
      waiting.filter(report => !onCard.has(report.resourceId)).map((report) =>
        h(
          "div",
          { key: report.resourceId, className: "mp-tools" },
          h(
            "span",
            null,
            (result.data.rows.find((r) => r.resourceId === report.resourceId)?.name ??
              report.packageName ??
              msg("enterprisePlugins")) + (report.observed === "restart-required" ? msg("restartPending") : msg("lastOperationUnconfirmed")),
          ),
          report.policy === "denied" && !report.resumable
            ? h("span", null, msg("restartTheWorkspaceManuallyToFinishDisabling"))
            : h(actions.Continue, { key: state.generation + ":" + report.operationId, installation: report, refresh, onDenied }),
        ),
      ),
    snapshot.versionUnavailable && h("p", { role: "status" }, msg("versionUnlistedOrUnavailableRefreshTheCatalog")),
    !rows.length && h(Empty, { title: search ? msg("noMatchingPlugins2") : msg("noEnterprisePluginsAvailable") },
      search ? msg("noMatchingEnterprisePluginsTryAnotherKeyword") : msg("onlyAvailableVersionsOfListedPluginsAuthorized")),
    h("p", { className: "mp-legend" }, msg("fromTheEnterprisePluginCenterOrganizationAnd")),
    installTarget &&
      h(InstallConfirm, {
        api,
        actions,
        row: installTarget.row,
        state,
        snapshot,
        installed: installTarget.installed,
        close: () => setInstallTarget(null),
        done: refresh,
      }),
    item &&
      h(Detail, {
        key: item.resourceId,
        api,
        state,
        snapshot,
        item,
        selected: selection.selected,
        setSelected: selected => setSelection(current => current && { ...current, selected }),
        position,
        local: local(item),
        actions,
        close,
        refresh,
      }),
  );
}
