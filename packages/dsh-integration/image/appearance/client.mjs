import { createElement as h, useSyncExternalStore } from "react";
import { brandMarkPaths, brandIconUrl } from "@mothership/ui/brand";
import { appearanceCss, bootMarker, packageId, tokens } from "./palette.mjs";
import { createWorkbenchAccount, decorateDocumentTitle } from "./account.mjs";

export const inject = ["slots", "theme"];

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

  let consoleUrl;
  const configuredUrl = window.__MOTHERSHIP_APPEARANCE__?.consoleUrl;
  if (configuredUrl) {
    const url = new URL(configuredUrl);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) {
      consoleUrl = url.origin;
    }
  }
  ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: packageId },
    ({ wide }) => h(AccountLink, { account, wide, consoleUrl })));
}
