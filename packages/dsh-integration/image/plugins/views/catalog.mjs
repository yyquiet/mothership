import { createElement as h, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ResourceIcon } from "../../resources/view.mjs";
import { Button, Dialog, Feedback, observedLabel, reasonLabel, useMarketView } from "../view.mjs";

function receiptLabel(row, report) {
  if (!report?.versionId || report.observed === "missing") return "企业审核";
  if (report.policy === "denied") return "最近回报 · 平台已停用";
  if (report.versionId !== row.versionId) return "有新版本";
  return "最近回报 · " + observedLabel[report.observed];
}

function InstallConfirm({ api, actions, row, updating, close, done }) {
  const [phase, setPhase] = useState("idle");
  const busy = useRef(false);
  const [operationId] = useState(() => crypto.randomUUID());
  const controller = useRef(null);
  // Closing/unmounting invalidates the browser read before any Host dispatch.
  useLayoutEffect(() => () => controller.current?.abort(), []);
  async function commit() {
    if (busy.current) return;
    busy.current = true;
    const request = new AbortController();
    controller.current = request;
    setPhase("checking");
    try {
      const readSignal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
      const fresh = await api.version(row.resourceId, row.versionId, readSignal);
      if (!fresh.current || fresh.definition.sha256 !== row.definition.sha256) {
        setPhase("unavailable");
        return;
      }
      request.signal.throwIfAborted();
      setPhase("dispatch");
      await actions.install(
        { resourceId: row.resourceId, versionId: row.versionId, sha256: fresh.definition.sha256, operationId },
        request.signal,
      );
      if (!request.signal.aborted) done();
    } catch (error) {
      if (!request.signal.aborted) setPhase([401, 403, 404].includes(error?.status) ? "unavailable" : "error");
    } finally {
      busy.current = false;
    }
  }
  const pending = phase === "checking" || phase === "dispatch";
  const label = updating ? "确认更新" : "确认安装";
  return h(
    Dialog,
    {
      title: updating ? "确认更新插件" : "安装到当前工作台",
      close,
      confirm: true,
      busy: pending,
      footer: [
        h(Button, { key: "cancel", onClick: close, disabled: pending }, "取消"),
        h(
          Button,
          { key: "submit", onClick: commit, primary: true, disabled: pending || phase === "unavailable" },
          label,
        ),
      ],
    },
    h("strong", null, row.name, " · v", row.packageVersion),
    h("p", null, "工作台将重新检查组织和版本权限，校验固定版本包后交由原生 DSH 安装。"),
    phase !== "idle" &&
      h(
        "p",
        { role: "status" },
        {
          checking: "正在重新检查版本…",
          dispatch: "正在等待工作台回执…",
          unavailable: "版本或授权已变化，请关闭并刷新目录。",
          error: "操作未得到成功回执，请重试。",
        }[phase],
      ),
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
    (installed?.versionId !== selected || installed.observed === "missing");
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
          (installed?.versionId ? "更新到" : "安装") + " v" + exact.packageVersion,
        ),
    },
    h("p", { className: "mp-package" }, item.packageName),
    h("p", null, "本地安装 · ", installed ? observedLabel[installed.observed] + "（最近回报）" : "暂无安装回报"),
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
              h("p", null, "发布时间 · ", new Date(exact.publishedAt).toLocaleDateString("zh-CN")),
            )
          : h(Feedback, { result: snapshot.detail, retry: () => load(selectedMeta) })),
    confirm &&
      canInstall &&
      h(InstallConfirm, {
        api,
        actions,
        row: exact,
        updating: Boolean(installed?.versionId),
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
    if (result?.status !== "ready") {
      setItem(null);
      setInstallTarget(null);
    }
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
  const receipt = (id) => result.data.receipts.find((row) => row.resourceId === id);
  return h(
    "section",
    { className: "ms-plugin-market" },
    h(
      "div",
      { className: "mp-tools" },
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
          { key: row.resourceId, className: "mp-card" },
          h(
            "div",
            { className: "mp-heading" },
            h("span", { className: "mp-icon" }, h(ResourceIcon, { name: "layers" })),
            h("div", null, h("h3", null, row.name), h("div", { className: "mp-package" }, row.packageName)),
          ),
          h("p", null, row.definition.description),
          h("small", null, "v", row.packageVersion, " · DSH ", row.definition.dshRange),
          h(
            "div",
            { className: "mp-foot" },
            h("span", null, receiptLabel(row, receipt(row.resourceId))),
            h(Button, { onClick: () => setItem(row) }, "查看详情"),
            actions?.install &&
              (receipt(row.resourceId)?.versionId !== row.versionId ||
                receipt(row.resourceId)?.observed === "missing") &&
              h(
                Button,
                { primary: true, onClick: () => setInstallTarget(row) },
                receipt(row.resourceId)?.versionId ? "更新" : "安装",
              ),
          ),
        ),
      ),
    ),
    !rows.length &&
      h("p", { className: "mp-feedback" }, search ? "没有匹配的企业插件。" : "当前工作台暂无可用企业插件。"),
    installTarget &&
      h(InstallConfirm, {
        api,
        actions,
        row: installTarget,
        updating: Boolean(receipt(installTarget.resourceId)?.versionId),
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
