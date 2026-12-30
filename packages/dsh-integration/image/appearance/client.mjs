import { createElement as h, useEffect, useSyncExternalStore } from "react";
import { brandMarkPaths, brandIcon, parseBrand, defaultBrand } from "@mothership/ui/brand";
import { nativeAppearance, bootMarker, packageId } from "./palette.mjs";
import { decorateDocumentTitle } from "./title.mjs";
import welcome from "./welcome.json" with { type: "json" };

export const inject = ["slots", "theme", "locale"];
const namespace = "mothership.appearance";

/** Uses the shared vector while retaining DSH's requested mark geometry. */
function BrandMark({ size, className, logo }) {
  if (logo) return h("img", { src: logo, width: size, height: size, className, style: { objectFit: "contain" }, alt: "" });
  return h("svg", { viewBox: "0 0 32 32", width: size, height: size, className, fill: "none", "aria-hidden": true },
    ...brandMarkPaths.map(d => h("path", { key: d, d, stroke: "currentColor", strokeWidth: 3, strokeLinejoin: "round" })));
}

/** Decorates the original Web client; all native navigation and session behavior stay owned by DSH. */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(namespace, welcome));
  const local = parseBrand(window.__MOTHERSHIP_APPEARANCE__?.brand) ?? defaultBrand;
  let current = local;
  const listeners = new Set();
  const subscribe = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useBrand = () => useSyncExternalStore(subscribe, () => current);
  const title = decorateDocumentTitle();
  // Follow the same main-view selection as DSH DocumentTitle. Never react to DOM title writes.
  ctx.slots.inject("shell.overlay", () => ctx.slots.register({ name: "shell.overlay", id: packageId },
    function WorkbenchTitle({ useSessions, usePanelInfo }) {
      const showSession = usePanelInfo(info => info.activePanelId === null);
      const sessionTitle = useSessions(state => showSession
        ? Object.values(state.byId).find(item => item.retainedBy.mainView > 0)?.title
        : undefined);
      useEffect(() => { title.setSession(sessionTitle); }, [sessionTitle]);
      return null;
    }));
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
    function render(event) {
      const { brand: input, name, device } = event?.detail ?? {};
      const brand = parseBrand(input) ?? local;
      title.setPresentation(brand.title ?? brand.name, typeof name === "string" ? name : "", typeof device === "string" ? device : "");
      if (release && JSON.stringify(brand) === JSON.stringify(current)) return;
      current = brand;
      for (const listener of listeners) listener();
      const { tokens, css } = nativeAppearance(brand);
      release?.();
      release = ctx.theme.overrideTokens(packageId, tokens);
      style.textContent = css;
      favicon.href = brandIcon(brand);
    }
    render();
    // A pull after subscribing covers a hot reload in either activation order.
    window.addEventListener("mothership:presentation", render);
    window.dispatchEvent(new Event("mothership:presentation-request"));
    return () => {
      window.removeEventListener("mothership:presentation", render);
      title.dispose();
      release?.();
      style.remove();
      favicon.remove();
      if (root.getAttribute("data-mothership-appearance") === packageId) {
        if (previous === null) root.removeAttribute("data-mothership-appearance");
        else root.setAttribute("data-mothership-appearance", previous);
      }
    };
  });
  ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.register({ name: "sidebar.brand.mark", priority: -100 },
    props => h(BrandMark, { ...props, logo: useBrand().logo })));
  ctx.slots.inject("conversation.hero.brand.mark", () => ctx.slots.register({
    name: "conversation.hero.brand.mark", priority: -100, locale: namespace,
  }, ({ size, className, t }) => h("span", { className: "ms-dsh-welcome" },
    h(BrandMark, { size, className, logo: useBrand().logo }), t("headline"))));
  ctx.slots.inject("sidebar.brand.name", () => ctx.slots.register({ name: "sidebar.brand.name", priority: -100 },
    () => {
      const { name } = useBrand();
      return h("span", { className: "ms-dsh-brand-name", title: name }, name);
    }));
  // Shadow the official decorative layer through its HOC cell; retain every native child.
  ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({ name: "conversation.hero.frame", id: "pixel-whale", priority: -100 },
    ({ children }) => children));
}
