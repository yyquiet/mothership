import { pluginFeedback } from "./feedback.mjs";
import { msg, displayLocale } from "../locale.mjs";
import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ResourceIcon } from "../resources/view.mjs";
import { createMarketState } from "./state.mjs";
import { dshWorkbenchReconnectEvent } from "../../contracts.ts";

/** Starts fresh reads when the native connection or visible workbench changes. Unmount invalidates pending replies. */
export function useMarketView(connection, load) {
  const [state] = useState(createMarketState);
  const snapshot = useSyncExternalStore(state.subscribe, state.getSnapshot);
  const section = useRef(null);
  const position = useRef(null);
  useLayoutEffect(() => {
    const forget = () => {
      position.current = null;
      if (section.current) section.current.style.minHeight = "";
    };
    const refresh = () => {
      forget();
      state.reset();
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot()) void state.read("list", load);
    };
    const visibility = () => {
      if (document.hidden) {
        const node = section.current;
        if (node && state.getSnapshot().list?.status === "ready") {
          const body = node.querySelector("dialog[open] .mp-body");
          position.current ??= { drawerTop: body?.scrollTop ?? 0 };
          // The native host owns the scrolling ancestor. Reserve the list's space while its rows are private.
          node.style.minHeight = node.getBoundingClientRect().height + "px";
        }
        state.reset();
      } else if (navigator.onLine && connection.generation.getSnapshot()) {
        void state.read("list", load);
      }
    };
    refresh();
    const unsubscribe = connection.generation.subscribe(refresh);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("offline", refresh);
    window.addEventListener("online", refresh);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("offline", refresh);
      window.removeEventListener("online", refresh);
      state.reset();
      forget();
    };
  }, [state, connection, load]);
  useLayoutEffect(() => {
    const status = snapshot.list?.status;
    if (snapshot.denied || status === "error" || status === "unavailable") position.current = null;
    if (section.current && (status === "ready" || !position.current)) section.current.style.minHeight = "";
  }, [snapshot.list, snapshot.denied]);
  return { state, snapshot, section, position, onDenied: state.denialHandler() };
}

/** Keeps request failures distinct from a confirmed empty list; reads may be retried in place. */
export function Feedback({ result, denied, retry }) {
  const message = denied
    ? msg("accessExpiredReopenTheWorkspace")
    : ({
        loading: msg("loading"),
        unavailable: pluginFeedback(result?.failure, "removedOrInaccessibleToThisWorkspace"),
        error: pluginFeedback(result?.failure, "couldNotLoadTryAgainLater"),
      }[result?.status] ?? msg("waitingForTheWorkspaceToConnect"));
  return h(
    "div",
    { className: "mp-feedback", role: "status" },
    message,
    denied && typeof window !== "undefined" && window.__MOTHERSHIP_WORKBENCH__?.consoleUrl && h(Button, {
      onClick: () => window.dispatchEvent(new Event(dshWorkbenchReconnectEvent)),
    }, msg("reconnect")),
    !denied && ["error", "unavailable"].includes(result?.status) && h(Button, { onClick: retry }, msg("retry")),
  );
}

/** Button within the scoped market surface. */
export function Button({ children, primary, link, className = "", ...props }) {
  return h("button", { type: "button", className: [primary && "mp-primary", link && "mp-link", className].filter(Boolean).join(" "), ...props }, children);
}

/** Informational guidance within the enterprise extension's existing theme. */
export function Notice({ title, children }) {
  return h("div", { className: "mp-notice" }, h(ResourceIcon, { name: "info", size: 18 }),
    h("div", null, h("strong", null, title), children && h("div", null, children)));
}

/** Empty content keeps the same visual hierarchy as the confirmed prototype. */
export function Empty({ title, children, glyph = "◇" }) {
  return h("div", { className: "mp-empty", role: "status" }, h("div", { className: "mp-empty-glyph", "aria-hidden": true }, glyph),
    h("h3", null, title), children && h("div", null, children));
}

/** Accessible native modal with built-in focus restoration, focus trap and Escape handling. */
export function Dialog({ inline, title, subtitle, close, busy, confirm, children, footer, headerContent, className = "", restorePosition }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (inline) return;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (restorePosition?.current) {
      ref.current.querySelector(".mp-body").scrollTop = restorePosition.current.drawerTop;
      restorePosition.current = null;
    }
  }, [restorePosition]);
  return h(
    inline ? "section" : "dialog",
    {
      className: "ms-plugin-market mp-dialog " + (inline ? "mp-drawer mp-inline" : confirm ? "mp-confirm" : "mp-drawer") + " " + className,
      ref,
      "aria-label": title,
      onCancel: (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) close();
      },
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!busy) close();
        }
      },
      onClick: (event) => {
        if (!busy && event.target === ref.current) close();
      },
    },
    h(
      "div",
      { className: "mp-frame" },
      h(
        "header",
        null,
        h("div", { className: "mp-dialog-heading" }, h("h2", null, title), subtitle && h("p", null, subtitle)),
        h(Button, { disabled: busy, onClick: close, "aria-label": msg("close") }, h(ResourceIcon, { name: "close" })),
      ),
      headerContent,
      h("section", { className: "mp-body" }, children),
      footer && h("footer", null, footer),
    ),
  );
}

/** Human-readable labels for immutable version availability and last observed installation reports. */
export const reasonLabel = {
  get allowed() { return msg("available"); },
  get withdrawn() { return msg("unlisted"); },
  get unavailable() { return msg("versionUnavailable"); },
  get organization() { return msg("organizationNotAuthorized"); },
  get dependency() { return msg("enterpriseDependencyUnavailable"); },
  get identity() { return msg("workspaceIdentityExpired"); },
};
const observedLabel = {
  get missing() { return msg("notInstalled"); },
  get disabled() { return msg("disabled2"); },
  get running() { return msg("running2"); },
  get "restart-required"() { return msg("restartRequired"); },
  get failed() { return msg("failed"); },
  get unknown() { return msg("statusUnconfirmed"); },
};

/** A saved native switch and a live component can disagree when another Bundle or override uses that component. */
export function runtimeStatus(report) {
  if (report.observed === "unknown") {
    const enabled = report.nativeEnabled ?? report.enabled;
    if (enabled === false && report.running && report.runningVia?.length) return msg("pluginDisabledComponentsInUseByOther");
    if (enabled === false && report.running) return msg("disabledComponentsStillRunning");
    if (enabled === true && !report.running) return msg("enabledComponentsNotRunning");
  }
  return observedLabel[report.observed] ?? msg("statusUnconfirmed");
}

/** Reports platform policy and the observed runtime outcome independently. */
export function installationStatus(report) {
  const policy =
    { denied: msg("platformAccessRevoked"), allowed: msg("platformAccessGranted"), unknown: msg("platformPolicyUnknown") }[report.policy] ?? msg("platformPolicyUnknown");
  return policy + " · " + runtimeStatus(report);
}

/** Display the publication or submission timestamp on the workbench calendar. */
export function pluginDate(value, withTime = false) {
  const date = new Date(value);
  const options = { timeZone: "Asia/Shanghai" };
  return withTime ? date.toLocaleString(displayLocale(), options) : date.toLocaleDateString(displayLocale(), options);
}
