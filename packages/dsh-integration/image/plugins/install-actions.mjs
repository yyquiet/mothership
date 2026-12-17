import { createElement as h, useEffect, useState } from "react";
import { newRequestId } from "@mothership/api/client";
import { dshPluginInstallMethod } from "../../contracts.ts";
import { Button, installationStatus } from "./view.mjs";

const phases = {
  checking: "重新检查工作台和版本",
  downloading: "下载并校验制品",
  prepared: "恢复材料已准备",
  disabling: "关闭旧版本",
  removing: "替换旧版本",
  installing: "原生安装中",
  staged: "已安装，正在复核授权",
  activating: "原生启用中",
  uncertain: "原生结果未知，等待核对",
  restored: "已恢复旧版本",
  failed: "操作失败",
  done: "已收到工作台回执",
};
const reasons = {
  "stale-operation": "授权状态已变化，请刷新后重新操作。",
  "runtime-unavailable": "平台暂时不可用，请稍后重试。",
  "receipt-pending": "工作台操作已记录，回报暂未确认。请重试以同步回执。",
  "local-changed": "本地插件已变化或无法升级，请刷新后重新确认。",
  "personal-conflict": "同名插件属于个人安装，无法替换。",
  "native-failed": "原生插件管理器未能应用更改。",
  "archive-integrity": "制品大小或摘要不符，请重新下载。",
  "outcome-unknown": "未收到原生结果，重试将先核对工作台。",
  restored: "新版未能应用，已恢复旧版本。",
  "restore-failed": "新版未能应用，旧版本也未恢复，请检查授权及工作台状态。",
  busy: "工作台正执行其他插件操作，请稍后重试。",
  "restart-required": "工作台有待重启的更改，请手动重启。",
  "reconcile-required": "先重试上一次操作，核对工作台结果。",
};
/** Presents only known Host error categories in member-facing UI. */
export const installationError = (code) => reasons[code] ?? "操作未得到成功回执，请重试。";
/** Describes the observed running state alongside a saved change waiting for restart. */
function resultText(row) {
  if ((row.policy === "denied" || row.manualEnableRequired) && row.observed === "restart-required" && row.running)
    return "当前仍在运行，需要显式重启才能完成停用。请手动重启工作台。";
  if (row.observed === "restart-required")
    return (
      (row.recovering ? "恢复旧版本的更改已保存。" : "") +
      (row.running ? "当前插件仍在运行。" : "当前插件尚未运行。") +
      "请手动重启工作台以应用更改。"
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
        setMessage(resultText(row));
        setWaitingRestart(row.phase === "waiting-restart");
        setFinished(row.phase !== "waiting-restart");
      } catch (error) {
        setMessage(installationError(error?.error) + " 核对工作台 · 操作编号 " + installation.operationId);
        setFinished(error?.error === "restored");
      } finally {
        setBusy(false);
      }
    }
    return h(
      "div",
      null,
      message && h("p", { role: "status" }, message),
      h(
        Button,
        { primary: !!label, disabled: busy, onClick: finished ? refresh : check },
        finished
          ? "完成"
          : busy
            ? "正在核对…"
            : installation.resumable && !restart
              ? label ?? "核对上次操作"
              : "核对重启结果",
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
        setError(installationError(e.error) + " 更改启停 · 操作编号 " + e.operationId);
      } finally {
        setBusy(false);
      }
    }
    return h(
      "div",
      null,
      (error || row.observed === "restart-required") && h("p", { role: "status" }, error || resultText(row)),
      row.manualEnableRequired &&
        row.observed === "disabled" &&
        row.policy === "allowed" &&
        h("p", { role: "status" }, "授权已恢复，插件保持关闭。可手动开启。"),
      row.policy === "denied" &&
        row.native?.application === "overridden" &&
        row.observed !== "disabled" &&
        h("p", { role: "status" }, "更高优先级的原生配置仍在生效，工作台将重试停用。"),
      row.phase === "waiting-restart" || (row.recovering && row.phase !== "failed")
        ? h(Continue, { installation: row, refresh })
        : row.policy !== "denied" &&
            (!recoveryOnly || row.manualEnableRequired) &&
            row.observed !== "restart-required" &&
            h(
              Button,
              { onClick: toggle, disabled: busy },
              busy ? "等待回执…" : recoveryOnly ? "确认恢复使用" : row.userEnabled && !row.manualEnableRequired ? "关闭企业插件" : "开启企业插件",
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
          if (row && !signal.aborted) onProgress?.(phases[row.phase]);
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
