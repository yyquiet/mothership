// Each mode is complete. The host does not fill missing colors from the deployment brand.
const light = {
  brand: "#374151", "brand-hover": "#334155", "brand-active": "#111827",
  forest: "#172033", "forest-raised": "#253147", "forest-selected": "#314360",
  accent: "#e4eaff", paper: "#f4f6fa", surface: "#ffffff", subtle: "#eef2f7",
  ink: "#111827", muted: "#475569", placeholder: "#596578", border: "#939fb0", divider: "#d8e0ec",
  "on-forest": "#ffffff", "muted-on-forest": "#c7d3e7", "orbit-line": "#8ab4ed", "orbit-dot": "#efaa62",
  success: "#166534", warning: "#854d0e", error: "#a82525", info: "#1d4ed8",
  "warning-bg": "#fef7e0", "error-bg": "#fff1f1", "info-bg": "#ebf3ff",
  field: "#ffffff", "on-brand": "#ffffff", "on-accent": "#172033",
  "error-hover": "#a11919", "error-active": "#801919", link: "#1d4ed8",
  "switch-track": "#374151", "switch-track-hover": "#334155", "switch-thumb": "#ffffff",
};
const dark = {
  ...light,
  brand: "#e4eaff", "brand-hover": "#f1f5ff", "brand-active": "#c5d1f5",
  paper: "#111827", surface: "#172033", field: "#121c2c", subtle: "#253147",
  ink: "#f4f6fa", muted: "#c7d3e7", placeholder: "#b4bfd1", border: "#606c83", divider: "#34415a",
  success: "#86efac", warning: "#fcd34d", error: "#fca5a5", info: "#93c5fd",
  "warning-bg": "#352c14", "error-bg": "#351c22", "info-bg": "#17294c",
  "on-brand": "#111827", "error-hover": "#fecaca", "error-active": "#f87171", link: "#93c5fd",
  "switch-track": "#314360", "switch-track-hover": "#475569",
};

export const standard = {
  themeApiVersion: 1, light, dark,
  metrics: { font: "system", fontSize: 14, headingSize: 26, controlHeight: 36, radius: 6, cardRadius: 14, selectionRadius: 12, spacing: 16 },
} as const;
