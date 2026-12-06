import { createElement as h, useCallback, useLayoutEffect, useState } from "react";
import { ResourceIcon } from "../../resources/view.mjs";
import { Button, Dialog, Empty, Feedback, installationStatus, pluginDate, reasonLabel, useMarketView } from "../view.mjs";

import { InstallConfirm, installedVersion } from "./confirm.mjs";

function receiptLabel(row, report) {
  if (!report) return "暂无安装回报 · 状态未知";
  const update = installedVersion(report) && report.versionId !== row.versionId ? " · 有新版本" : "";
  return (
    (report.source === "host" ? "工作台实时观察 · " : "最近回报 · ") +
    installationStatus(report) +
    update +
    (report.observedAt ? " · " + pluginDate(report.observedAt, true) : "")
  );
}

function Detail({ api, state, snapshot, item, installed, actions, close, refresh }) {
  const [confirm, setConfirm] = useState(false);
  const [selected, setSelected] = useState(item.versionId);
  const history = snapshot.history;
  const selectedMeta = history?.data?.find((row) => row.versionId === selected);
  const exact = snapshot.detail?.data;
  const canInstall =
    actions?.install &&
    exact?.current &&
    exact.versionId === selected &&
    selectedMeta?.reason === "allowed" &&
    !installed?.resumable &&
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
      close,
      footer:
        canInstall &&
        h(
          Button,
          { primary: true, onClick: () => setConfirm(true) },
          (installedVersion(installed) ? "更新到" : "安装") + " v" + exact.packageVersion,
        ),
    },
    h("p", { className: "mp-package" }, item.packageName),
    h("p", null, "本地安装 · ", receiptLabel(item, installed)),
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
      canInstall &&
      h(InstallConfirm, {
        api,
        actions,
        row: exact,
        state,
        snapshot,
        installed,
        versions: history.data,
        close: () => setConfirm(false),
        done: refresh,
      }),
  );
}

/** The enterprise tab reads the browser catalog and workspace receipts; native Plugin Manager retains its installed list. */
export function Catalog({ api, connection, actions }) {
  const load = useCallback(
    async (signal) => {
      const [rows, receipts] = await Promise.all([api.catalog(signal), api.installed(signal)]);
      return { rows, receipts };
    },
    [api],
  );
  const [state, snapshot] = useMarketView(connection, load);
  const listing = snapshot.list?.data;
  // A slow native profile must not consume the platform catalog's independent read deadline.
  useLayoutEffect(() => {
    if (!listing || !actions?.observations) return;
    void state.read("observations", async (signal) => {
      const live = await actions.observations(signal);
      if (!Array.isArray(live)) throw Error("Invalid workspace observations");
      const ids = new Set(live.map((row) => row.resourceId));
      const missing = listing.receipts
        .filter((row) => !ids.has(row.resourceId))
        .map((row) => ({ ...row, fresh: false, policy: "unknown", observed: "unknown" }));
      return { listing, receipts: [...live, ...missing] };
    });
    return () => state.clear("observations");
  }, [listing, actions, state]);
  useLayoutEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot())
        void state.read("list", load, true);
    }, 60000);
    return () => clearInterval(timer);
  }, [connection, state, load]);
  const [search, setSearch] = useState("");
  const [item, setItem] = useState(null);
  const [installTarget, setInstallTarget] = useState(null);
  const result = snapshot.list;
  const close = () => {
    setInstallTarget(null);
    setItem(null);
    state.clear("history");
    state.clear("detail");
  };
  const refresh = () => {
    close();
    void state.read("list", load);
  };
  // Any discarded list (disconnect, visibility change, new handoff) also discards the selection.
  useLayoutEffect(() => {
    const live = (target) =>
      result?.data?.rows.some((row) => row.resourceId === target?.resourceId && row.versionId === target?.versionId);
    setItem((target) => (live(target) ? target : null));
    setInstallTarget((target) => (live(target) ? target : null));
  }, [result]);
  if (result?.status !== "ready")
    return h(
      "section",
      { className: "ms-plugin-market" },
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
  const receipt = (id) => receipts.find((row) => row.resourceId === id);
  return h(
    "section",
    { className: "ms-plugin-market" },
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
      rows.map((row) =>
        h(
          "article",
          { key: row.resourceId, className: "mp-card mp-catalog-card" },
          h(
            "div",
            { className: "mp-heading" },
            h("span", { className: "mp-icon" }, h(ResourceIcon, { name: "layers", size: 25 })),
            h("div", null, h("h3", null, row.name), h("div", { className: "mp-package" }, row.packageName)),
            h("span", { className: "mp-tag mp-tag-success" }, installedVersion(receipt(row.resourceId)) === row.versionId ? "已安装" : installedVersion(receipt(row.resourceId)) ? "有新版本" : "企业审核"),
          ),
          h("p", { className: "mp-description" }, row.definition.description),
          h("div", { className: "mp-meta" }, h("span", null, "v", row.packageVersion), h("span", null, "兼容 DSH ", row.definition.dshRange)),
          h("p", { className: "mp-receipt" }, receiptLabel(row, receipt(row.resourceId))),
          h(
            "div",
            { className: "mp-foot" },
            h(Button, { link: true, onClick: () => setItem(row) }, "查看详情"),
            actions?.install &&
              !receipt(row.resourceId)?.resumable &&
              installedVersion(receipt(row.resourceId)) !== row.versionId &&
              (receipt(row.resourceId)?.source !== "host" ||
                receipt(row.resourceId)?.observed === "unknown" ||
                receipt(row.resourceId)?.versionId !== row.versionId ||
                receipt(row.resourceId)?.observed === "missing") &&
              h(
                Button,
                { primary: true, onClick: () => setInstallTarget(row) },
                installedVersion(receipt(row.resourceId)) ? "更新" : "安装",
              ),
          ),
        ),
      ),
    ),
    actions?.Continue &&
      waiting.map((report) =>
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
        row: installTarget,
        state,
        snapshot,
        installed: receipt(installTarget.resourceId),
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
        installed: receipt(item.resourceId),
        actions,
        close,
        refresh,
      }),
  );
}
