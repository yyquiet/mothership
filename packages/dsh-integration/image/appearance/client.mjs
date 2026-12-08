import { createElement as h, useSyncExternalStore } from "react";
import { brandMarkPaths, brandIconUrl } from "@mothership/ui/brand";
import { appearanceCss, bootMarker, packageId, tokens } from "./palette.mjs";
import { createWorkbenchAccount, decorateDocumentTitle } from "./account.mjs";
import { installWorkbenchConnection } from "./connection.mjs";
import { RestartAction } from "./restart.mjs";
import { dshWorkbenchConnectionPath, dshWorkbenchContextKey, dshWorkbenchReconnectEvent, readWorkbenchContext, workbenchReconnectUrl } from "../../contracts.ts";

export const inject = ["slots", "theme", "connection"];

/** Uses the native sidebar geometry for both collapsed and expanded recovery actions. */
function RecoveryAction({ recovery, wide, reconnect, hasTarget }) {
  const snapshot = useSyncExternalStore(recovery.subscribe, recovery.getSnapshot);
  const targetKnown = hasTarget();
  const action = targetKnown ? "重新连接工作台" : "返回 Mothership 控制台";
  const showReconnect = ["denied", "exhausted", "error"].includes(snapshot.status);
  const message = { undefined: "正在连接工作台…", denied: "工作台访问已失效", exhausted: "自动重连失败", paused: "等待联网或返回页面", error: "工作台连接不可用" }[snapshot.status]
    ?? (snapshot.status === "connecting" ? `正在重新连接${snapshot.attempt ? `（第 ${snapshot.attempt} 次）` : ""}…` : "");
  return h("div", { className: "ms-dsh-recovery", hidden: !message },
    wide && message && h("span", { className: "ms-dsh-recovery-status", role: "status" }, message),
    showReconnect && h("button", { type: "button", className: "ms-dsh-console-link", onClick: reconnect,
      title: message ? `${message}，点击${action}` : action, "aria-label": action },
      h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": true },
        h("path", { d: "M20 10a8 8 0 1 0 0 5m0-10v5h-5" })), wide && (targetKnown ? "重新连接" : "返回控制台")));
}

/** Uses the shared vector while retaining DSH's requested mark geometry. */
function BrandMark({ size, className }) {
  return h("svg", { viewBox: "0 0 32 32", width: size, height: size, className, fill: "none", "aria-hidden": true },
    ...brandMarkPaths.map(d => h("path", { key: d, d, stroke: "currentColor", strokeWidth: 3, strokeLinejoin: "round" })));
}

/** The native footer owns its width; long account names must not push the sidebar or its controls. */
function AccountLink({ account, wide, consoleUrl }) {
  const identity = useSyncExternalStore(account.subscribe, account.getSnapshot);
  const name = identity && (identity.name || identity.email);
  if (!identity && !consoleUrl) return null;
  const action = consoleUrl ? "返回 Mothership 控制台" : "";
  const title = identity ? [`当前工作台账号：${name}`, identity.email, identity.organizationName, action].filter(Boolean).join("\n") : action;
  return h(consoleUrl ? "a" : "span", { className: "ms-dsh-console-link", href: consoleUrl, title, "aria-label": title },
    name ? h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": true },
      h("circle", { cx: 12, cy: 12, r: 9 }), h("circle", { cx: 12, cy: 9, r: 3 }), h("path", { d: "M5.5 18c1-3 3-4.5 6.5-4.5s5.5 1.5 6.5 4.5" }))
      : h("span", { "aria-hidden": true }, "↗"),
    wide ? h("span", { className: "ms-dsh-account-name" }, name || "返回控制台") : null,
    wide && name && consoleUrl ? h("span", { className: "ms-dsh-account-return", "aria-hidden": true }, "↗") : null);
}

/** Decorates the original Web client; all native navigation and session behavior stay owned by DSH. */
export function apply(ctx) {
  const account = createWorkbenchAccount();
  let consoleUrl;
  const configuredUrl = window.__MOTHERSHIP_APPEARANCE__?.consoleUrl;
  if (configuredUrl) {
    const url = new URL(configuredUrl);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) consoleUrl = url.origin;
  }
  if (consoleUrl) {
    let context = null;
    const workspaceId = location.hostname.split(".")[0];
    try { context = readWorkbenchContext(JSON.parse(sessionStorage.getItem(dshWorkbenchContextKey)), workspaceId); } catch { /* Storage is optional; the authenticated probe can supply the hints. */ }
    const reconnect = () => location.assign(workbenchReconnectUrl(consoleUrl, context, location.pathname + location.search + location.hash));
    const adapter = installWorkbenchConnection(ctx.connection, {
      reconnect, available: () => navigator.onLine && !document.hidden,
      check: async signal => {
        const response = await fetch(dshWorkbenchConnectionPath, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
        if (response.status === 200) {
          const value = readWorkbenchContext(await response.json(), workspaceId);
          signal.throwIfAborted();
          if (!value) throw Error("Invalid workbench identity");
          context = value;
        }
        return response;
      },
    });
    ctx.effect(() => {
      const resume = () => { adapter.recovery.resume(); void adapter.refresh(); };
      window.addEventListener("online", resume);
      window.addEventListener("offline", resume);
      window.addEventListener("focus", resume);
      document.addEventListener("visibilitychange", resume);
      window.addEventListener(dshWorkbenchReconnectEvent, reconnect);
      return () => {
        window.removeEventListener("online", resume);
        window.removeEventListener("offline", resume);
        window.removeEventListener("focus", resume);
        document.removeEventListener("visibilitychange", resume);
        window.removeEventListener(dshWorkbenchReconnectEvent, reconnect);
        adapter.dispose();
      };
    });
    ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: packageId + ":recovery" },
      ({ wide }) => h(RecoveryAction, { recovery: adapter.recovery, wide, reconnect, hasTarget: () => !!context })));
  }
  ctx.effect(() => {
    const title = decorateDocumentTitle();
    const unsubscribe = account.subscribe(() => {
      const identity = account.getSnapshot();
      title.setName(identity && (identity.name || identity.email));
    });
    const refresh = () => { if (document.visibilityState !== "hidden") void account.refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    void account.refresh();
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      unsubscribe();
      title.dispose();
      account.dispose();
    };
  });
  ctx.effect(() => ctx.theme.overrideTokens(packageId, tokens));
  ctx.effect(() => {
    const root = document.documentElement;
    const previous = root.getAttribute("data-mothership-appearance");
    root.setAttribute("data-mothership-appearance", packageId);
    const style = document.createElement("style");
    style.dataset.plugin = packageId;
    style.textContent = appearanceCss;
    document.head.append(style);
    // Bootstrap is a first-paint bridge, not a second persistent theme layer.
    for (const node of document.head.querySelectorAll("style")) {
      if (node.textContent.startsWith(bootMarker)) node.remove();
    }
    const favicon = document.createElement("link");
    favicon.rel = "icon";
    favicon.href = brandIconUrl;
    document.head.append(favicon);
    return () => {
      style.remove();
      favicon.remove();
      if (root.getAttribute("data-mothership-appearance") === packageId) {
        if (previous === null) root.removeAttribute("data-mothership-appearance");
        else root.setAttribute("data-mothership-appearance", previous);
      }
    };
  });
  for (const name of ["sidebar.brand.mark", "conversation.hero.brand.mark"]) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -100 }, BrandMark));
  }
  ctx.slots.inject("sidebar.brand.name", () => ctx.slots.register({ name: "sidebar.brand.name", priority: -100 },
    () => h("span", { className: "ms-dsh-brand-name" }, "Mothership")));
  // Shadow the official decorative layer through its HOC cell; retain every native child.
  ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({ name: "conversation.hero.frame", id: "pixel-whale", priority: -100 },
    ({ children }) => children));

  ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: packageId },
    ({ wide }) => h(AccountLink, { account, wide, consoleUrl })));
  ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: packageId + ":restart" },
    ({ wide }) => h(RestartAction, { wide, account })));
}
