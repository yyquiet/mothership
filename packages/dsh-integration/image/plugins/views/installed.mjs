import { installationError } from "../install-actions.mjs";
import { pluginFeedback } from "../feedback.mjs";
import { msg, displayLocale, subscribeLocale } from "../../locale.mjs";
import { useSyncExternalStore, createElement as h, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Feedback, runtimeStatus, useMarketView } from "../view.mjs";

/** Keep the native action row compact; the browser's top layer prevents clipping by its scroll containers. */
function EnterpriseTag({ children, forced }) {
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
    "aria-haspopup": "dialog", "aria-expanded": open, onMouseEnter: show, onClick: show }, msg(forced ? "defaultInstall" : "enterprisePlugins")),
  h("div", { ref: panel, id, popover: "auto", role: "dialog", "aria-label": msg("enterprisePluginDetails"), className: "mp-enterprise-info" },
    h("strong", null, msg("enterprisePlugins")), children));
}

/** Read-only management facts; exceptional recovery stays inside the information panel. */
function EnterpriseFacts({ row, actions, refresh, onDenied }) {
  const enabled = row.nativeEnabled ?? row.userEnabled;
  const resumable = row.operationId && typeof row.phase === "string" &&
    (!["done", "restored", "failed"].includes(row.phase) || row.reason === "runtime-unavailable");
  return h("div", null,
    h("dl", null,
      h("div", null, h("dt", null, msg("management")), h("dd", null, msg("enterpriseManaged"))),
      h("div", null, h("dt", null, msg("platformAccess")), h("dd", null, { allowed: msg("platformAccessGranted"), denied: msg("platformAccessRevoked") }[row.policy] ?? msg("cannotConfirmYet"))),
      h("div", null, h("dt", null, msg("pluginSwitch")), h("dd", null, enabled === true ? msg("enabled") : enabled === false ? msg("disabled") : msg("cannotConfirmYet"))),
      h("div", null, h("dt", null, msg("componentStatus")), h("dd", null, runtimeStatus(row))),
      row.runningVia?.length > 0 && h("div", null, h("dt", null, msg("usedBy2")), h("dd", null,
        h("ul", null, row.runningVia.map(name => h("li", { key: name }, name))))),
    ),
    (row.phase === "failed" || row.phase === "restored") &&
      h("p", { role: "status" }, installationError(row.phase === "restored" ? "restored" : row.reason)),
    row.forceInstall ? row.observed === "restart-required" && h("p", null, msg("changesArePendingRestartTheWorkspaceManually")) : resumable && actions.Continue
      ? h(actions.Continue, { installation: { ...row, resumable: true }, refresh, onDenied })
      : row.manualEnableRequired && actions.Controls && h(actions.Controls, { installation: row, refresh, onDenied, recoveryOnly: true }),
    h("p", { className: "mp-enterprise-help" }, msg(row.forceInstall ? "forcedPluginHint" : "useTheNativeControlsOnThisPage")));
}

/** Only the Host ledger may identify an enterprise bundle, including one removed from the catalog. */
export function InstalledActions({ subject, actions, connection }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const resolve = useCallback(async (signal) => {
    const result = await actions.resolveManaged(subject.pkg, signal);
    if (result !== null && (!result || typeof result.observed !== "string" || typeof result.policy !== "string"))
      throw Error("Invalid enterprise ownership result");
    return result;
  }, [actions, subject.pkg]);
  const { state, snapshot, onDenied } = useMarketView(connection, resolve);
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
      pluginFeedback(snapshot.list?.failure, "enterpriseManagementStatusUnavailable"),
      h(Button, { onClick: refresh }, msg("retry")),
    );
  else if (snapshot.list?.status !== "ready")
    content = h(
      "div",
      null,
      h(Feedback, { result: snapshot.list, denied: snapshot.denied, retry: refresh }),
    );
  else content = h(EnterpriseFacts, { key: state.generation, row, actions, refresh, onDenied });
  return h(EnterpriseTag, { forced: row?.forceInstall }, content);
}
