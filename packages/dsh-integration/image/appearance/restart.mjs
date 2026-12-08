import { createElement as h, useId, useRef, useState, useSyncExternalStore } from "react";
import { dshResourceBindingHeader, dshWorkbenchRestartPath } from "../../contracts.ts";

/** Pins confirmation to the workspace shown when the member opened the dialog. */
export function RestartAction({ wide, account }) {
  const identity = useSyncExternalStore(account.subscribe, account.getSnapshot);
  const dialog = useRef(null);
  const heading = useId();
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = () => {
    setTarget(identity);
    setError("");
    dialog.current.showModal();
  };
  const submit = async () => {
    if (busy || !target?.binding) return;
    setBusy(true);
    try {
      const response = await fetch(dshWorkbenchRestartPath, { method: "POST", credentials: "same-origin",
        headers: { [dshResourceBindingHeader]: target.binding }, cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(60_000) });
      if (response.status === 204) {
        // Native client plugins are loaded at page boot, after the new Host is ready.
        location.reload();
        return;
      }
      const reply = await response.json();
      setError(typeof reply?.error === "string" ? reply.error : "无法确认重启结果，请重新连接工作台查看。");
    } catch {
      setError("无法确认重启结果，请重新连接工作台查看。");
    }
    setBusy(false);
  };
  return h("div", null,
    h("button", { className: "ms-dsh-console-link ms-dsh-restart", type: "button", onClick: open,
      disabled: !identity?.binding || busy, title: "重启 DSH", "aria-label": "重启 DSH" },
      h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": true },
        h("path", { d: "M12 2v9m-5-6a8 8 0 1 0 10 0" })), wide && "重启 DSH"),
    h("dialog", { ref: dialog, className: "ms-dsh-restart-dialog", "aria-labelledby": heading,
      onCancel: event => { if (busy) event.preventDefault(); } },
      h("strong", { id: heading }, "重启 DSH"),
      h("p", null, target && `${target.organizationName} · ${target.name || target.email}`),
      h("p", null, "重启会中断正在运行的任务。工作台文件会保留，DSH 就绪后将刷新当前页面。"),
      busy && h("p", { role: "status" }, "正在重启，等待 DSH 就绪…"),
      error && h("p", { role: "alert" }, error),
      h("div", { className: "ms-dsh-restart-actions" },
        h("button", { type: "button", disabled: busy, onClick: () => dialog.current.close() }, error ? "关闭" : "取消"),
        !error && h("button", { type: "button", disabled: busy, onClick: submit }, "确认重启"))));
}
