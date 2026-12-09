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
  return { state, snapshot, section, position };
}

/** Keeps request failures distinct from a confirmed empty list; reads may be retried in place. */
export function Feedback({ result, denied, retry }) {
  const message = denied
    ? "工作台访问已失效，请重新进入工作台。"
    : ({
        loading: "正在读取…",
        unavailable: "内容已下架或当前工作台无权访问。",
        error: "读取失败，请稍后重试。",
      }[result?.status] ?? "正在等待工作台连接。");
  return h(
    "div",
    { className: "mp-feedback", role: "status" },
    message,
    denied && typeof window !== "undefined" && window.__MOTHERSHIP_APPEARANCE__?.consoleUrl && h(Button, {
      onClick: () => window.dispatchEvent(new Event(dshWorkbenchReconnectEvent)),
    }, "重新连接"),
    !denied && ["error", "unavailable"].includes(result?.status) && h(Button, { onClick: retry }, "重试"),
  );
}

/** Button within the scoped market surface. */
export function Button({ children, primary, link, className = "", ...props }) {
  return h("button", { type: "button", className: [primary && "mp-primary", link && "mp-link", className].filter(Boolean).join(" "), ...props }, children);
}

/** Informational guidance within the enterprise extension's existing theme. */
export function Notice({ title, children }) {
  return h("div", { className: "mp-notice" }, h(ResourceIcon, { name: "info", size: 18 }),
    h("div", null, h("strong", null, title), children && h("p", null, children)));
}

/** Empty content keeps the same visual hierarchy as the confirmed prototype. */
export function Empty({ title, children, glyph = "◇" }) {
  return h("div", { className: "mp-empty", role: "status" }, h("div", { className: "mp-empty-glyph", "aria-hidden": true }, glyph),
    h("h3", null, title), children && h("p", null, children));
}

/** Accessible native modal with built-in focus restoration, focus trap and Escape handling. */
export function Dialog({ title, subtitle, close, busy, confirm, children, footer, headerContent, className = "", restorePosition }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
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
    "dialog",
    {
      className: "ms-plugin-market mp-dialog " + (confirm ? "mp-confirm" : "mp-drawer") + " " + className,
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
        h(Button, { disabled: busy, onClick: close, "aria-label": "关闭" }, h(ResourceIcon, { name: "close" })),
      ),
      headerContent,
      h("section", { className: "mp-body" }, children),
      footer && h("footer", null, footer),
    ),
  );
}

/** Human-readable labels for immutable version availability and last observed installation reports. */
export const reasonLabel = {
  allowed: "可用",
  withdrawn: "已下架",
  unavailable: "版本不可用",
  organization: "组织未获授权",
  dependency: "企业资源依赖不可用",
  identity: "工作台身份失效",
};
const observedLabel = {
  missing: "未安装",
  disabled: "已停用",
  running: "运行中",
  "restart-required": "需要重启",
  failed: "失败",
  unknown: "运行状态待确认",
};

/** A saved native switch and a live component can disagree when another Bundle or override uses that component. */
export function runtimeStatus(report) {
  if (report.observed === "unknown") {
    const enabled = report.nativeEnabled ?? report.enabled;
    if (enabled === false && report.running && report.runningVia?.length) return "本插件已关闭 · 组件由其他插件使用中";
    if (enabled === false && report.running) return "已关闭，组件仍在运行";
    if (enabled === true && !report.running) return "已开启，组件尚未运行";
  }
  return observedLabel[report.observed] ?? "运行状态待确认";
}

/** Reports platform policy and the observed runtime outcome independently. */
export function installationStatus(report) {
  const policy =
    { denied: "平台已撤权", allowed: "平台已授权", unknown: "平台策略未知" }[report.policy] ?? "平台策略未知";
  return policy + " · " + runtimeStatus(report);
}

/** Display the publication or submission timestamp on the workbench calendar. */
export function pluginDate(value, withTime = false) {
  const date = new Date(value);
  const options = { timeZone: "Asia/Shanghai" };
  return withTime ? date.toLocaleString("zh-CN", options) : date.toLocaleDateString("zh-CN", options);
}
