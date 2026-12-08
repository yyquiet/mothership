import { createElement as h, useId, useLayoutEffect, useRef, useState } from "react";
import { dshResourceBindingHeader, dshWorkbenchRestartPath } from "../../contracts.ts";

/** Pins confirmation to the workspace shown when the member opened the dialog. */
export function RestartDialog({ target, onClose }) {
  const dialog = useRef(null);
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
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
  return h("dialog", { ref: dialog, onClose, className: "ms-dsh-restart-dialog", "aria-labelledby": heading,
      onCancel: event => { if (busy) event.preventDefault(); } },
      h("strong", { id: heading }, "重启 DSH"),
      h("p", null, target && `${target.organizationName} · ${target.name || target.email}`),
      h("p", null, "重启会中断正在运行的任务。工作台文件会保留，DSH 就绪后将刷新当前页面。"),
      busy && h("p", { role: "status" }, "正在重启，等待 DSH 就绪…"),
      error && h("p", { role: "alert" }, error),
      h("div", { className: "ms-dsh-restart-actions" },
        h("button", { type: "button", disabled: busy, onClick: () => dialog.current.close() }, error ? "关闭" : "取消"),
        !error && h("button", { type: "button", disabled: busy, onClick: submit }, "确认重启")));
}
