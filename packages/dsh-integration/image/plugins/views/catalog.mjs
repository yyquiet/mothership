import { createElement as h, useCallback, useLayoutEffect, useState } from "react";
import { isPluginUpgrade } from "@mothership/plugins/version";
import { ResourceIcon } from "../../resources/view.mjs";
import { Button, Dialog, Empty, Feedback, installationStatus, pluginDate, reasonLabel, runtimeStatus, useMarketView } from "../view.mjs";

import { InstallConfirm, installedVersion } from "./confirm.mjs";

/** Enterprise receipts identify managed ownership; only the native inventory decides package presence. */
function localInstallation(row, inventory, listing, report, observationStatus) {
  if (inventory?.status !== "ready" || inventory.data?.listing !== listing)
    return { badge: "状态待确认", label: inventory?.status === "error" ? "暂时无法读取本地安装状态，请刷新重试。" : "正在读取本地安装状态…" };
  const local = inventory.data.items.find(pkg => pkg.packageName === row.packageName);
  if (!local) return { badge: "未安装", label: "未安装", canInstall: !report?.resumable };
  const managed = local.nativeIdentity && report?.nativeIdentity === local.nativeIdentity && installedVersion(report) &&
    report.packageName === local.packageName && report.packageVersion === local.packageVersion ? report : null;
  const update = managed && managed.versionId !== row.versionId && isPluginUpgrade(local.packageVersion, row.packageVersion) &&
    !managed.resumable && managed.observed !== "restart-required";
  let hint = local.runningVia?.length ? "组件使用方：" + local.runningVia.join("、") : null;
  if (managed?.ownership === "reconfirm") hint = "企业安装记录已变化，升级时需重新确认。";
  else if (!managed && !hint) {
    if (observationStatus === "loading") hint = "正在核对企业安装记录…";
    else if (observationStatus === "error" || observationStatus === "unavailable") hint = "暂时无法核对企业安装记录，请刷新重试。";
    else hint = "请在“已安装”中管理此插件。";
  }
  const status = managed ? installationStatus({ ...managed, ...local, nativeEnabled: local.enabled,
    observed: managed.observed === "restart-required" ? "restart-required" : local.observed }) : runtimeStatus(local);
  return {
    badge: update ? "有新版本" : "已安装",
    label: "本地 " + (local.packageVersion ? "v" + local.packageVersion : "版本待确认") + " · " + status,
    managed,
    canInstall: !!update,
    hint,
  };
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
          (installedVersion(installed) ? "升级到" : "安装") + " v" + exact.packageVersion,
        ),
    },
    h("p", { className: "mp-package" }, item.packageName),
    h("p", null, "本地安装 · ", local.label),
    local.hint && h("p", null, local.hint),
    h("p", null, "使用范围 · 当前工作台组织"),
    h("h3", null, "版本记录"),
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
              h("span", null, version.current ? "当前发布 · " : "", reasonLabel[version.reason]),
              h("p", null, version.notes || "无更新说明"),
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
              h("h3", null, "版本详情"),
              h("p", null, exact.definition.description),
              h("p", null, "兼容 DSH · ", exact.definition.dshRange),
              h("p", null, "发布时间 · ", pluginDate(exact.publishedAt)),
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
  const load = useCallback(
    async (signal) => {
      return { rows: await api.catalog(signal), receipts: [] };
    },
    [api],
  );
  const { state, snapshot, section, position } = useMarketView(connection, load);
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
    const read = () => state.read("observations", async (signal) => {
      const live = await actions.observations(signal);
      if (!Array.isArray(live)) throw Error("Invalid workspace observations");
      const ids = new Set(live.map((row) => row.resourceId));
      const missing = listing.receipts
        .filter((row) => !ids.has(row.resourceId))
        .map((row) => ({ ...row, fresh: false, policy: "unknown", observed: "unknown" }));
      return { listing, receipts: [...live, ...missing] };
    });
    void read();
    // Policy reconciliation can advance the ledger while observations are being collected.
    const timer = setInterval(() => {
      if (state.getSnapshot().observations?.status === "error" && !document.hidden &&
          navigator.onLine && connection.generation.getSnapshot()) void read();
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
  const waiting = receipts.filter((r) => r.source === "host" && (r.resumable || r.observed === "restart-required"));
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
          "aria-label": "搜索企业插件",
          placeholder: "搜索企业插件",
          value: search,
          onChange: (event) => setSearch(event.target.value),
        }),
      ),
      h("span", null, rows.length, " 个可用插件"),
      h(Button, { onClick: refresh }, "刷新"),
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
            h("span", { className: "mp-tag" + (installation.badge === "有新版本" ? " mp-tag-warning" : installation.badge === "已安装" ? " mp-tag-success" : "") }, installation.badge),
          ),
          h("p", { className: "mp-description" }, row.definition.description),
          h("div", { className: "mp-meta" }, h("span", null, "v", row.packageVersion), h("span", null, "兼容 DSH ", row.definition.dshRange)),
          h("p", { className: "mp-receipt" }, pending
            ? pending.resumeAction === "install" ? "上次安装未完成" : "上次更新未完成"
            : installation.label),
          installation.hint && h("p", { className: "mp-receipt" }, installation.hint),
          h(
            "div",
            { className: "mp-foot" },
            h(Button, { link: true, onClick: () => {
              position.current = null;
              setSelection({ resourceId: row.resourceId, versionId: row.versionId, selected: row.versionId });
            } }, "查看详情"),
            pending && actions?.Continue && h(actions.Continue, {
              key: pending.operationId, installation: pending, refresh,
              label: pending.resumeAction === "install" ? "继续安装" : "继续更新",
            }),
            actions?.install &&
              installation.canInstall &&
              h(
                Button,
                { primary: true, onClick: () => setInstallTarget({ row, installed: installation.managed }) },
                installation.managed ? "升级到 v" + row.packageVersion : "安装",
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
              "企业插件") + (report.observed === "restart-required" ? " · 等待重启" : " · 上次操作待核对"),
          ),
          report.policy === "denied" && !report.resumable
            ? h("span", null, "请手动重启工作台以完成停用。")
            : h(actions.Continue, { installation: report, refresh }),
        ),
      ),
    snapshot.versionUnavailable && h("p", { role: "status" }, "所选版本已下架或不可用，请刷新目录。"),
    !rows.length && h(Empty, { title: search ? "没有匹配的插件" : "暂无可安装的企业插件" },
      search ? "没有匹配的企业插件，换一个关键词试试。" : "当前工作台暂无可用企业插件。仅展示当前组织获授权、已上架且版本可用的插件。"),
    h("p", { className: "mp-legend" }, "来自企业插件中心。安装与激活前会再次检查当前组织和版本权限。"),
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
