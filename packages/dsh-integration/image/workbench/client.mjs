import { syncWorkbenchLanguage } from "./language.mjs";
import { createPresentationStore } from "./presentation.mjs";
import { installLocale, msg, displayLocale, subscribeLocale } from "../locale.mjs";
import { createElement as h, useEffect, useState, useSyncExternalStore } from "react";
import { defaultBrand } from "@mothership/ui/brand";
import { styles } from "./styles.mjs";
import { createWorkbenchAccount } from "./account.mjs";
import { installWorkbenchConnection } from "./connection.mjs";
import { apiData } from "../api.mjs";
import { AccountMenu, glyph } from "./account-menu.mjs";
import { dshWorkbenchConnectionPath, dshWorkbenchContextKey, dshWorkbenchReconnectEvent, readWorkbenchContext, workbenchReconnectUrl } from "../../contracts.ts";

export const inject = ["locale", "configForms", "slots", "connection"];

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

/** Decorates the original Web client; all native navigation and session behavior stay owned by DSH. */
export function apply(ctx) {
  installLocale(ctx, "mothership.workbench");
  let consoleUrl;
  const configuredUrl = window.__MOTHERSHIP_WORKBENCH__?.consoleUrl;
  if (configuredUrl) {
    const url = new URL(configuredUrl);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) consoleUrl = url.origin;
  }
  const presentation = createPresentationStore({ consoleUrl });
  const account = createWorkbenchAccount(fetch, consoleUrl ? presentation.revoke : undefined);
  const useBrand = () => useSyncExternalStore(presentation.subscribe, () => presentation.getSnapshot().brand);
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
    const revoke = () => {
      account.revoke();
      presentation.revoke();
    };
    const adapter = installWorkbenchConnection(ctx.connection, {
      direct: /^l-[a-f0-9-]{36}\.[a-f0-9]{32}\.localhost$/.test(location.hostname),
      reconnect, available: () => navigator.onLine && !document.hidden,
      check: async signal => {
        const recovering = adapter.recovery.getSnapshot().status === "connecting";
        const resumePresentation = presentation.beginConnectionCheck(recovering);
        const resumeAccount = account.beginConnectionCheck(recovering);
        const response = await fetch(dshWorkbenchConnectionPath, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
        if (!signal.aborted && (response.status === 401 || response.status === 403)) revoke();
        if (response.status === 200) {
          const value = target(apiData(await response.json(), response));
          signal.throwIfAborted();
          if (!value || context && (context.workspaceId !== value.workspaceId || context.userId !== value.userId ||
              context.organizationId !== value.organizationId || context.mode !== value.mode)) {
            revoke();
            throw Error("Invalid workbench identity");
          }
          if (context) {
            void resumePresentation();
            void resumeAccount();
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
    const style = document.createElement("style");
    style.textContent = styles;
    document.head.append(style);
    const publish = () => {
      const { brand, visualTheme, themeKey } = presentation.getSnapshot();
      const identity = account.getSnapshot();
      window.dispatchEvent(new CustomEvent("mothership:presentation", { detail: {
        brand, visualTheme, themeKey,
        name: identity && (identity.name || identity.email),
        device: identity?.workbench?.source === "cloud" ? msg("cloudWorkspace") : identity?.workbench?.name,
      } }));
    };
    window.addEventListener("mothership:presentation-request", publish);
    const unsubscribe = account.subscribe(publish);
    const stopLanguage = subscribeLocale(publish);
    const stopPresentation = presentation.subscribe(publish);
    const stop = presentation.start({ onVisible: !!consoleUrl });
    const refresh = () => { if (document.visibilityState !== "hidden") void account.refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    void account.refresh();
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("mothership:presentation-request", publish);
      unsubscribe();
      stopLanguage();
      stopPresentation();
      stop();
      style.remove();
      account.dispose();
      window.dispatchEvent(new Event("mothership:presentation"));
    };
  });
  ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: "@mothership/dsh-workbench" },
    ({ wide }) => {
      useSyncExternalStore(subscribeLocale, displayLocale);
      const { name } = useBrand();
      return h("div", { className: "ms-dsh-footer" },
        recoveryProps && h(RecoveryAction, { ...recoveryProps, wide, name }), h(AccountMenu, { account, wide, consoleUrl, connection: ctx.connection.state }));
    }));
}
