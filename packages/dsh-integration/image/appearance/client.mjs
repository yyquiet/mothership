import { createElement as h } from "react";
import { brandMarkPaths, brandIconUrl } from "@mothership/ui/brand";
import { appearanceCss, bootMarker, packageId, tokens } from "./palette.mjs";

export const inject = ["slots", "theme"];

/** Uses the shared vector while retaining DSH's requested mark geometry. */
function BrandMark({ size, className }) {
  return h("svg", { viewBox: "0 0 32 32", width: size, height: size, className, fill: "none", "aria-hidden": true },
    ...brandMarkPaths.map(d => h("path", { key: d, d, stroke: "currentColor", strokeWidth: 3, strokeLinejoin: "round" })));
}

/** Decorates the original Web client; all native navigation and session behavior stay owned by DSH. */
export function apply(ctx) {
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

  const consoleUrl = window.__MOTHERSHIP_APPEARANCE__?.consoleUrl;
  if (consoleUrl) {
    const url = new URL(consoleUrl);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) {
      ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name: "sidebar.footer.action", id: packageId },
        ({ wide }) => h("a", { className: "ms-dsh-console-link", href: url.origin, "aria-label": "返回 Mothership 控制台" },
          h("span", { "aria-hidden": true }, "↗"), wide ? "返回控制台" : null)));
    }
  }
}
