import { createElement as h, Fragment, useSyncExternalStore } from "react";
import { readDshWorkbenchVisualTheme } from "../../visual-theme.ts";
import { brandMarkPaths, brandIcon, parseBrand, defaultBrand } from "@mothership/ui/brand";
import { nativeAppearance, bootMarker, packageId } from "./palette.mjs";
import { decorateDocumentTitle } from "./title.mjs";

export const inject = ["slots", "theme"];

/** Uses the shared vector while retaining DSH's requested mark geometry. */
function BrandMark({ size, className, logo }) {
  if (logo) return h("img", { src: logo, width: size, height: size, className, style: { objectFit: "contain" }, alt: "" });
  return h("svg", { viewBox: "0 0 32 32", width: size, height: size, className, fill: "none", "aria-hidden": true },
    ...brandMarkPaths.map(d => h("path", { key: d, d, stroke: "currentColor", strokeWidth: 3, strokeLinejoin: "round" })));
}

/** Decorates the original Web client; all native navigation and session behavior stay owned by DSH. */
export function apply(ctx) {
  const local = parseBrand(window.__MOTHERSHIP_APPEARANCE__?.brand) ?? defaultBrand;
  let current = local;
  let currentTheme = null;
  const managed = !!window.__MOTHERSHIP_WORKBENCH__?.consoleUrl;
  const listeners = new Set();
  const subscribe = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useBrand = () => useSyncExternalStore(subscribe, () => current);
  function ThemeScene() {
    const scene = useSyncExternalStore(subscribe, () => currentTheme?.scene);
    return scene ? h("img", { className: "ms-dsh-theme-scene", src: scene, key: scene, alt: "", "aria-hidden": true, decoding: "async", draggable: false,
      onError: event => { event.currentTarget.hidden = true; } }) : null;
  }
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
    const title = decorateDocumentTitle();
    let lastThemeInput;
    let themeKey = JSON.stringify(null);
    function render(event) {
      const { brand: input, visualTheme, name, device } = event?.detail ?? {};
      const brand = parseBrand(input) ?? local;
      title.setName(typeof name === "string" ? name : "", typeof device === "string" ? device : "");
      title.setBrand(brand.title ?? brand.name);
      const themeInput = managed ? visualTheme : undefined;
      const theme = themeInput === lastThemeInput && release ? currentTheme : readDshWorkbenchVisualTheme(themeInput);
      lastThemeInput = themeInput;
      const nextThemeKey = theme === currentTheme ? themeKey : JSON.stringify(theme);
      if (release && nextThemeKey === themeKey && JSON.stringify(brand) === JSON.stringify(current)) return;
      current = brand;
      currentTheme = theme;
      themeKey = nextThemeKey;
      for (const listener of listeners) listener();
      const { tokens, css } = nativeAppearance(brand, theme);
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
      current = local;
      currentTheme = null;
      for (const listener of listeners) listener();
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
  // Keep the scroll body in the same position in the tree across phases and scene updates.
  ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({ name: "conversation.hero.frame", id: "pixel-whale", priority: -100 },
    ({ hero, children }) => managed ? h(Fragment, null, hero ? h(ThemeScene) : null, children) : children));
}
