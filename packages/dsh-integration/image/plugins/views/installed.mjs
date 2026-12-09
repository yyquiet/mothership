import { createElement as h, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Feedback, runtimeStatus, useMarketView } from "../view.mjs";

/** Keep the native action row compact; the browser's top layer prevents clipping by its scroll containers. */
function EnterpriseTag({ children }) {
  const id = useId(), trigger = useRef(null), panel = useRef(null), container = useRef(null), timer = useRef(null);
  const [open, setOpen] = useState(false);
  const cancel = () => clearTimeout(timer.current);
  const position = () => {
    if (!panel.current?.matches(":popover-open")) return;
    const anchor = trigger.current.getBoundingClientRect(), box = panel.current.getBoundingClientRect();
    panel.current.style.left = Math.max(12, Math.min(anchor.left, innerWidth - box.width - 12)) + "px";
    panel.current.style.top = Math.max(12, anchor.bottom + 8 + box.height <= innerHeight - 12
      ? anchor.bottom + 8 : anchor.top - box.height - 8) + "px";
  };
  const show = () => { cancel(); if (!panel.current.matches(":popover-open")) panel.current.showPopover(); position(); };
  const hide = () => { cancel(); if (panel.current?.matches(":popover-open")) panel.current.hidePopover(); };
  useLayoutEffect(position, [children]);
  useEffect(() => {
    const node = panel.current;
    const toggle = event => setOpen(event.newState === "open");
    node.addEventListener("toggle", toggle);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => { cancel(); node.removeEventListener("toggle", toggle);
      window.removeEventListener("resize", position); window.removeEventListener("scroll", position, true); };
  }, []);
  return h("span", {
    ref: container, className: "ms-plugin-market mp-installed",
    onMouseEnter: cancel,
    onMouseLeave: () => { timer.current = setTimeout(() => { if (!container.current?.contains(document.activeElement)) hide(); }, 180); },
    onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) hide(); },
  },
  h("button", { ref: trigger, type: "button", className: "mp-tag mp-enterprise-tag", "aria-controls": id,
    "aria-haspopup": "dialog", "aria-expanded": open, onMouseEnter: show, onClick: show }, "企业插件"),
  h("div", { ref: panel, id, popover: "auto", role: "dialog", "aria-label": "企业插件信息", className: "mp-enterprise-info" },
    h("strong", null, "企业插件"), children));
}

/** Read-only management facts; exceptional recovery stays inside the information panel. */
function EnterpriseFacts({ row, actions, refresh }) {
  const enabled = row.nativeEnabled ?? row.userEnabled;
  const resumable = row.operationId && typeof row.phase === "string" &&
    (!["done", "restored", "failed"].includes(row.phase) || row.reason === "runtime-unavailable");
  return h("div", null,
    h("dl", null,
      h("div", null, h("dt", null, "管理方式"), h("dd", null, "企业受管")),
      h("div", null, h("dt", null, "平台授权"), h("dd", null, { allowed: "平台已授权", denied: "平台已撤权" }[row.policy] ?? "暂时无法确认")),
      h("div", null, h("dt", null, "插件开关"), h("dd", null, enabled === true ? "已开启" : enabled === false ? "已关闭" : "暂时无法确认")),
      h("div", null, h("dt", null, "组件状态"), h("dd", null, runtimeStatus(row))),
      row.runningVia?.length > 0 && h("div", null, h("dt", null, "组件使用方"), h("dd", null,
        h("ul", null, row.runningVia.map(name => h("li", { key: name }, name))))),
    ),
    resumable && actions.Continue
      ? h(actions.Continue, { installation: { ...row, resumable: true }, refresh })
      : row.manualEnableRequired && actions.Controls && h(actions.Controls, { installation: row, refresh, recoveryOnly: true }),
    h("p", { className: "mp-enterprise-help" }, "启停和卸载请使用页面上的原生操作。"));
}

/** Only the Host ledger may identify an enterprise bundle, including one removed from the catalog. */
export function InstalledActions({ subject, actions, connection }) {
  const resolve = useCallback(async (signal) => {
    const result = await actions.resolveManaged(subject.pkg, signal);
    if (result !== null && (!result || typeof result.observed !== "string" || typeof result.policy !== "string"))
      throw Error("Invalid enterprise ownership result");
    return result;
  }, [actions, subject.pkg]);
  const { state, snapshot } = useMarketView(connection, resolve);
  const row = snapshot.list?.data;
  const managed = (snapshot.list?.status === "ready" && row && typeof row.observed === "string" && typeof row.policy === "string") || !!snapshot.list?.retryBackground;
  const poll = !snapshot.denied && (managed || ["error", "unavailable"].includes(snapshot.list?.status));
  useEffect(() => {
    if (!poll) return;
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot())
        void state.read("list", resolve, true);
    }, 5000);
    return () => clearInterval(timer);
  }, [poll, connection, state, resolve]);
  // Pending or failed first reads cannot establish enterprise ownership.
  if (!managed || snapshot.denied) return null;
  const refresh = () => state.read("list", resolve, true);
  let content;
  if (
    !snapshot.denied &&
    (["error", "unavailable"].includes(snapshot.list?.status) ||
      (snapshot.list?.status === "ready" &&
        (!row || typeof row.observed !== "string" || typeof row.policy !== "string")))
  )
    content = h(
      "div",
      { role: "status" },
      "企业管理状态暂时无法读取。",
      h(Button, { onClick: refresh }, "重试"),
    );
  else if (snapshot.list?.status !== "ready")
    content = h(
      "div",
      null,
      h(Feedback, { result: snapshot.list, denied: snapshot.denied, retry: refresh }),
    );
  else content = h(EnterpriseFacts, { row, actions, refresh });
  return h(EnterpriseTag, null, content);
}
