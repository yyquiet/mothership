import { createElement as h } from "react";

export function ArchiveArt() {
  return h(
    "svg",
    { viewBox: "0 0 154 100", "aria-hidden": true, className: "me-art" },
    h(
      "pattern",
      { id: "me-export-grid", width: "24", height: "12", patternUnits: "userSpaceOnUse" },
      h("path", {
        d: "M0 6 12 0 24 6 12 12Z",
        fill: "none",
        stroke: "var(--ms-brand)",
        opacity: ".26",
        strokeWidth: ".6",
      }),
    ),
    h(
      "radialGradient",
      { id: "me-export-fade" },
      h("stop", { offset: ".18", stopColor: "var(--ms-on-forest)" }),
      h("stop", { offset: "1", stopColor: "var(--ms-on-forest)", stopOpacity: "0" }),
    ),
    h(
      "mask",
      { id: "me-export-glow" },
      h("ellipse", { cx: "78", cy: "66", rx: "79", ry: "47", fill: "url(#me-export-fade)" }),
    ),
    h(
      "linearGradient",
      { id: "me-export-face", x2: "0.1", y2: "1" },
      h("stop", { stopColor: "var(--ms-accent)" }),
      h("stop", { offset: "1", stopColor: "var(--ms-orbit-line)" }),
    ),
    h(
      "linearGradient",
      { id: "me-export-side", x2: "0", y2: "1" },
      h("stop", { stopColor: "var(--ms-orbit-line)" }),
      h("stop", { offset: "1", stopColor: "var(--ms-forest-selected)" }),
    ),
    h(
      "linearGradient",
      { id: "me-export-lid", x1: "0", y1: "0", x2: "1", y2: ".7" },
      h("stop", { stopColor: "var(--ms-on-forest)" }),
      h("stop", { offset: "1", stopColor: "var(--ms-accent)" }),
    ),
    h("rect", { width: "154", height: "100", fill: "url(#me-export-grid)", mask: "url(#me-export-glow)" }),
    h(
      "g",
      { strokeLinejoin: "round", strokeLinecap: "round" },
      h("path", { d: "m29 73 40 21 47-23-40-19Z", fill: "var(--ms-forest)", opacity: ".22" }),
      h("path", { d: "M41 48 73 32 105 48 73 64Z", fill: "var(--ms-forest)", stroke: "var(--ms-orbit-line)" }),
      h("path", {
        d: "M41 48 31 35 63 20 73 32ZM73 32 84 20 115 35 105 48Z",
        fill: "url(#me-export-side)",
        stroke: "var(--ms-orbit-line)",
        strokeWidth: ".75",
      }),
      h("path", {
        d: "M51 34 73 23 95 34V45L73 56 51 45Z",
        fill: "var(--ms-forest-raised)",
        stroke: "var(--ms-orbit-line)",
      }),
      h("path", { d: "M51 35 73 46 95 35M73 46V56", fill: "none", stroke: "var(--ms-orbit-line)" }),
      h("path", {
        d: "M51 28 73 17 95 28V33L73 44 51 33Z",
        fill: "var(--ms-forest-selected)",
        stroke: "var(--ms-orbit-line)",
      }),
      h("path", { d: "M51 28 73 17 95 28 73 39Z", fill: "var(--ms-orbit-line)" }),
      h("path", {
        d: "M51 19 73 8 95 19V23L73 34 51 23Z",
        fill: "var(--ms-orbit-line)",
        stroke: "var(--ms-accent)",
        strokeWidth: ".7",
      }),
      h("path", { d: "M51 19 73 8 95 19 73 30Z", fill: "url(#me-export-lid)" }),
      h("path", { d: "m63 19 6-3 6 3-6 3Zm8 4 6-3 6 3-6 3Zm0-8 6-3 6 3-6 3Z", fill: "var(--ms-forest-selected)" }),
      h("path", {
        d: "M41 48 73 64V90L41 74Z",
        fill: "url(#me-export-face)",
        stroke: "var(--ms-accent)",
        strokeWidth: ".6",
      }),
      h("path", {
        d: "M73 64 105 48V74L73 90Z",
        fill: "url(#me-export-side)",
        stroke: "var(--ms-orbit-line)",
        strokeWidth: ".7",
      }),
      h("path", {
        d: "M41 48 73 64 61 73 29 57ZM73 64 105 48 117 57 85 73Z",
        fill: "url(#me-export-lid)",
        stroke: "var(--ms-accent)",
        strokeWidth: ".6",
      }),
      h("path", { d: "M84 78 92 74M84 81 89 78.5", stroke: "var(--ms-accent)", strokeWidth: "1.1" }),
      h("path", { d: "M123 21V31M118 26H128M22 44H28M25 41V47", stroke: "var(--ms-brand)", strokeWidth: "1.3" }),
      h("circle", { cx: "128", cy: "65", r: "1.45", fill: "var(--ms-brand)" }),
      h("circle", { cx: "43", cy: "17", r: "1.2", fill: "var(--ms-brand)" }),
    ),
  );
}
