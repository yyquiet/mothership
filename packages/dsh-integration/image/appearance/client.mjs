import { syncWorkbenchLanguage } from "./language.mjs";
import { installLocale, msg, displayLocale, subscribeLocale } from "../locale.mjs";
import { createElement as h, useEffect, useState, useSyncExternalStore } from "react";
import { brandMarkPaths, brandIcon, createBrandStore, defaultBrand } from "@mothership/ui/brand";
import { nativeAppearance, bootMarker, packageId } from "./palette.mjs";
import { createWorkbenchAccount, decorateDocumentTitle } from "./account.mjs";
import { installWorkbenchConnection } from "./connection.mjs";
import { apiData } from "../api.mjs";
import { AccountMenu, glyph } from "./account-menu.mjs";
import { dshWorkbenchAppearancePath, dshWorkbenchConnectionPath, dshWorkbenchContextKey, dshWorkbenchReconnectEvent, readWorkbenchContext, workbenchReconnectUrl } from "../../contracts.ts";

export const inject = ["locale", "configForms", "slots", "theme", "connection"];

/** Uses the native sidebar geometry for both collapsed and expanded recovery actions. */
function RecoveryAction({ recovery, wide, reconnect, hasTarget, name = defaultBrand.name }) {
  const snapshot = useSyncExternalStore(recovery.subscribe, recovery.getSnapshot);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    // Returning to a cached DSH tab must allow another explicit handoff.
    const restored = () => setOpening(false);
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);
  const targetKnown = hasTarget();
  const action = targetKnown ? msg("reconnectWorkspace") : msg("returnToTheConsole", { v0: name });
  const showReconnect = ["denied", "exhausted", "error"].includes(snapshot.status);
  const message = { undefined: msg("connectingToWorkspace"), denied: msg("workspaceAccessExpired"), exhausted: msg("reconnectionFailed"), paused: msg("waitingForAConnectionOrForYou"), error: msg("workspaceConnectionUnavailable") }[snapshot.status]
    ?? (snapshot.status === "connecting" ? msg("reconnecting", { v0: snapshot.attempt ? msg("attempt", { v0: snapshot.attempt }) : "" }) : "");
  if (opening) return h("div", { className: "ms-dsh-recovery" },
    h("span", { className: "ms-dsh-recovery-status", role: "status", "aria-label": msg("reconnectingToWorkspace") },
      wide ? msg("reconnecting2") : "…"));
  return h("div", { className: "ms-dsh-recovery", hidden: !message },
    !showReconnect && wide && message && h("span", { className: "ms-dsh-recovery-status", role: "status" }, message),
    showReconnect && h("button", { type: "button", className: "ms-dsh-console-link", onClick: () => { setOpening(true); reconnect(); },
      title: message ? msg("select", { v0: message, v1: action }) : action, "aria-label": action },
      glyph("offline", "ms-dsh-offline-icon"), wide && (targetKnown ? msg("reconnect") : msg("returnToConsole")), wide && glyph("arrow", "ms-dsh-end-icon")));
}

/** Uses the shared vector while retaining DSH's requested mark geometry. */
function BrandMark({ size, className, logo }) {
  if (logo) return h("img", { src: logo, width: size, height: size, className, style: { objectFit: "contain" }, alt: "" });
  return h("svg", { viewBox: "0 0 32 32", width: size, height: size, className, fill: "none", "aria-hidden": true },
    ...brandMarkPaths.map(d => h("path", { key: d, d, stroke: "currentColor", strokeWidth: 3, strokeLinejoin: "round" })));
}

/** Decorates the original Web client; all native navigation and session behavior stay owned by DSH. */
export function apply(ctx) {
  installLocale(ctx, "mothership.appearance");
  const account = createWorkbenchAccount();
  const appearance = createBrandStore(async signal => {
    const response = await fetch(dshWorkbenchAppearancePath, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
    return apiData(await response.json(), response);
  });
  const useBrand = () => useSyncExternalStore(appearance.subscribe, appearance.getSnapshot);
  let consoleUrl;
  const configuredUrl = window.__MOTHERSHIP_APPEARANCE__?.consoleUrl;
  if (configuredUrl) {
    const url = new URL(configuredUrl);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) consoleUrl = url.origin;
  }
  let recoveryProps;
  if (consoleUrl) {
    if (ctx.configForms && ctx.locale) ctx.effect(() => syncWorkbenchLanguage(ctx, consoleUrl));
    let context = null;
    const hostLabel = location.hostname.split(".")[0];
    const target = value => {
      const hint = readWorkbenchContext(value, hostLabel);
      return hint && { mode: "relay", ...hint };
    };
    try { context = target(JSON.parse(sessionStorage.getItem(dshWorkbenchContextKey))); } catch { /* Storage is optional; the authenticated probe can supply the hints. */ }
    const reconnect = () => location.assign(workbenchReconnectUrl(consoleUrl, context, location.pathname + location.search + location.hash));
    const adapter = installWorkbenchConnection(ctx.connection, {
      direct: /^l-[a-f0-9-]{36}\.[a-f0-9]{32}\.localhost$/.test(location.hostname),
      reconnect, available: () => navigator.onLine && !document.hidden,
      check: async signal => {
        const response = await fetch(dshWorkbenchConnectionPath, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
        if (response.status === 200) {
          const value = target(apiData(await response.json(), response));
          signal.throwIfAborted();
          if (!value || context && (context.workspaceId !== value.workspaceId || context.userId !== value.userId ||
              context.organizationId !== value.organizationId || context.mode !== value.mode)) {
            throw Error("Invalid workbench identity");
          }
          context = value;
          try { sessionStorage.setItem(dshWorkbenchContextKey, JSON.stringify(context)); } catch { /* Keep the in-memory context. */ }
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
    recoveryProps = { recovery: adapter.recovery, reconnect, hasTarget: () => !!context };
  }
  ctx.effect(() => {
    const title = decorateDocumentTitle();
    const updateTitle = () => {
      const brand = appearance.getSnapshot();
      title.setBrand(brand.title ?? brand.name);
    };
    const stopTitle = appearance.subscribe(updateTitle);
    updateTitle();
    const updateAccount = () => {
      const identity = account.getSnapshot();
      title.setName(identity && (identity.name || identity.email), identity?.workbench?.source === "cloud" ? msg("cloudWorkspace") : identity?.workbench?.name);
    };
    const unsubscribe = account.subscribe(updateAccount);
    const stopLanguage = subscribeLocale(updateAccount);
    const refresh = () => { if (document.visibilityState !== "hidden") void account.refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    void account.refresh();
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      unsubscribe();
      stopTitle();
      stopLanguage();
      title.dispose();
      account.dispose();
    };
  });
  ctx.effect(() => {
    const root = document.documentElement;
    const previous = root.getAttribute("data-mothership-appearance");
    root.setAttribute("data-mothership-appearance", packageId);
    const style = document.createElement("style");
    style.dataset.plugin = packageId;
    document.head.append(style);
    // Bootstrap is a first-paint bridge, not a second persistent theme layer.
    for (const node of document.head.querySelectorAll("style")) {
      if (node.textContent.startsWith(bootMarker)) node.remove();
    }
    const favicon = document.createElement("link");
    favicon.rel = "icon";
    document.head.append(favicon);
    let release;
    function render() {
      const brand = appearance.getSnapshot();
      const { tokens, css } = nativeAppearance(brand);
      release?.();
      release = ctx.theme.overrideTokens(packageId, tokens);
      style.textContent = css;
      favicon.href = brandIcon(brand);
    }
    render();
    const unsubscribe = appearance.subscribe(render);
    const stop = appearance.start();
    return () => {
      stop();
      unsubscribe();
      release?.();
      style.remove();
      favicon.remove();
      if (root.getAttribute("data-mothership-appearance") === packageId) {
        if (previous === null) root.removeAttribute("data-mothership-appearance");
        else root.setAttribute("data-mothership-appearance", previous);
      }
    };
  });
  for (const name of ["sidebar.brand.mark", "conversation.hero.brand.mark"]) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -100 },
      props => h(BrandMark, { ...props, logo: useBrand().logo })));
  }
  ctx.slots.inject("sidebar.brand.name", () => ctx.slots.register({ name: "sidebar.brand.name", priority: -100 },
    () => {
      const { name } = useBrand();
      return h("span", { className: "ms-dsh-brand-name", title: name }, name);
    }));
  // Shadow the official decorative layer through its HOC cell; retain every native child.
  ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({ name: "conversation.hero.frame", id: "pixel-whale", priority: -100 },
    ({ children }) => children));

  ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: packageId },
    ({ wide }) => {
      useSyncExternalStore(subscribeLocale, displayLocale);
      const { name } = useBrand();
      return h("div", { className: "ms-dsh-footer" },
        recoveryProps && h(RecoveryAction, { ...recoveryProps, wide, name }), h(AccountMenu, { account, wide, consoleUrl, connection: ctx.connection.state }));
    }));
}
