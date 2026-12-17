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
      h("dt", null, oldId ? "版本变更" : "安装版本"),
      h(
        "dd",
        null,
        oldId ? (loading ? "正在读取旧版本" : old ? "v" + old.packageVersion : "旧版本未知") + " → " : "",
        "v" + row.packageVersion,
      ),
      h("dt", null, "组织范围"),
      h("dd", null, "当前工作台组织"),
      h("dt", null, "发布来源"),
      h("dd", null, "企业插件中心 · 企业审核通过"),
      h("dt", null, "离线运行依赖"),
      h(
        "dd",
        null,
        bundled.length
          ? "已随包交付 · " + bundled.map((dep) => dep.name + "@" + dep.version).join("、")
          : "无第三方随包依赖",
      ),
    ),
    h("p", null, "安装时重新验权并校验制品摘要，不执行安装脚本。"),
    installed?.ownership === "reconfirm" && h("p", null, "本地安装与原记录有变化，来源仍指向同一企业归档。确认后将核验旧版归档，并用新版替换当前安装。"),
    oldId && h("p", null, "更新将保留配置及用户数据。若新版激活失败，仅在旧版仍获授权且可用时尝试恢复旧版。"),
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
    let stage = "复核版本";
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
          stage = "等待工作台回执";
          setMessage("正在等待工作台回执…");
          setPhase("dispatch");
        },
        onProgress: (text) => {
          if (text && !request.signal.aborted) {
            stage = text;
            setMessage(text);
          }
        },
      });
      if (!request.signal.aborted) {
        if (result?.observed) {
          setMessage(resultText(result));
          setPhase("complete");
        } else done();
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setMessage(installationError(error?.error) + " " + stage + " · 操作编号 " + operationId);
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
      title: oldId ? "确认更新插件" : "安装到当前工作台",
      close: dismiss,
      confirm: true,
      busy: pending,
      footer:
        phase === "complete"
          ? h(Button, { onClick: done, primary: true }, "完成")
          : [
              h(Button, { key: "cancel", onClick: dismiss, disabled: pending }, "取消"),
              h(
                Button,
                { key: "submit", onClick: commit, primary: true, disabled: pending || loadingHistory },
                phase === "error" ? "重试" : oldId ? "确认更新" : "确认安装",
              ),
            ],
    },
    h(InstallFacts, {
      row,
      installed,
      versions: versions ?? snapshot.installHistory?.data,
      loading: loadingHistory,
    }),
    phase !== "idle" && h("p", { role: "status" }, phase === "checking" ? "正在重新检查版本…" : message),
  );
}
