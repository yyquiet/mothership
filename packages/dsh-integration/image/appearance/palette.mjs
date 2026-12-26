import { brandPalettes, colors as c, darkColors as d, fontFamily } from "@mothership/ui/theme";

export const packageId = "@mothership/dsh-appearance";
export const bootMarker = "/* mothership-appearance-bootstrap */";
const pair = (light, dark = light) => ({ light, dark });
const nativeFonts = {
  system: fontFamily,
  sans: 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif',
  serif: 'Georgia, "Songti SC", SimSun, serif',
};

// DSH owns color-scheme; shared CSS variables must follow it without a second preference store.
const themeVariables = (c, d, font = fontFamily) => `:root{--ms-font:${font};${Object.entries(c)
  .map(([name, value]) => `--ms-${name}:light-dark(${value},${d[name]})`).join(";")}}`;

/** Native theme layers retain DSH's durable light/dark/system preference. */
const mapTokens = (c, d, font = fontFamily) => ({
  "--dsw-alias-bg-base": pair(c.paper, d.paper),
  "--dsw-alias-bg-layer-1": pair(c.surface, d.surface),
  "--dsw-alias-bg-layer-2": pair(c.surface, d.surface),
  "--dsw-alias-bg-layer-3": pair(c.subtle, d.subtle),
  "--dsw-alias-bg-overlay": pair(c.surface, d.surface),
  "--dsw-alias-bg-module-platform": pair(c.subtle, d.subtle),
  "--dsw-alias-label-primary": pair(c.ink, d.ink),
  "--dsw-alias-label-primary-dimmed": pair(c.ink, d.ink),
  "--dsw-alias-label-primary-bluish": pair(c.ink, d.ink),
  "--dsw-alias-label-primary-foreground": pair(c["on-brand"], d["on-brand"]),
  "--dsw-alias-label-secondary": pair(c.muted, d.muted),
  "--dsw-alias-label-tertiary": pair(c.placeholder, d.placeholder),
  "--dsw-alias-label-caption": pair(c.muted, d.muted),
  "--dsw-alias-label-on-color": pair(c["on-brand"], d["on-brand"]),
  "--dsw-alias-border-l1": pair(c.divider, d.divider),
  "--dsw-alias-border-l2": pair(c.divider, d.divider),
  "--dsw-alias-border-l3": pair(c.border, d.border),
  "--dsw-alias-border-l4": pair(c.border, d.border),
  "--dsw-alias-border-selected": pair(c.brand, d.brand),
  "--dsw-alias-brand-primary": pair(c.brand, d.brand),
  "--dsw-alias-brand-text": pair(c.link ?? c.brand, d.link ?? d.brand),
  "--dsw-alias-brand-primary-new-colorprimary-new-color": pair(c.brand, d.brand),
  "--dsw-alias-state-business-primary": pair(c.brand, d.brand),
  "--dsw-alias-state-business-tertiary": pair(c.subtle, d.subtle),
  "--dsw-alias-state-success-primary": pair(c.success, d.success),
  "--dsw-alias-state-warn-primary": pair(c.warning, d.warning),
  "--dsw-alias-state-error-primary": pair(c.error, d.error),
  "--dsw-alias-interactive-bg-hover": pair(c.subtle, d.subtle),
  "--dsw-alias-interactive-bg-active": pair(c.subtle, d.subtle),
  "--dsw-alias-interactive-bg-selected": pair(c.subtle, d.subtle),
  "--dsw-alias-button-primary-fill": pair(c.brand, d.brand),
  "--dsw-alias-button-primary-hover": pair(c["brand-hover"], d["brand-hover"]),
  "--dsw-alias-button-elevated-fill": pair(c.surface, d.surface),
  "--dsw-alias-button-floating-fill": pair(c.surface, d.surface),
  "--dsw-alias-button-floating-hover": pair(c.paper, d.paper),
  "--dsw-alias-button-info-fill": pair(c.brand, d.brand),
  "--dsw-alias-button-info-hover": pair(c["brand-hover"], d["brand-hover"]),
  "--dsw-alias-card-fill": pair(c.surface, d.surface),
  "--dsw-alias-card-fill-hover": pair(c.paper, d.paper),
  "--dsw-alias-card-tile-fill": pair(c.subtle, d.subtle),
  "--dsw-alias-settings-card-fill": pair(c.surface, d.surface),
  "--dsw-alias-settings-card-stroke": pair(c.divider, d.divider),
  "--dsw-specific-sidebar-fill": pair(c.forest, d.forest),
  "--dsw-specific-bubble": pair(c.subtle, d.subtle),
  "--dsw-specific-bubble-highlight": pair(c.subtle, d.subtle),
  "--dsw-specific-input-major": pair(c.surface, d.field),
  "--dsw-menu-surface-fill": pair(c.surface, d.surface),
  "--dsw-specific-menu": pair(c.surface, d.surface),
  "--dsw-alias-menu-group-header-fill": pair(c.paper, d.paper),
  "--dsw-alias-menu-icon": pair(c.muted, d.muted),
  "--dsw-focus-ring-color": pair(c.brand, d.brand),
  "--dsw-radius-sm": pair("8px"),
  "--dsw-radius-md": pair("12px"),
  "--dsw-radius-lg": pair("16px"),
  "--dsh-font-family-text-default": pair(font),
});

/** Default native mappings remain available before a gateway reply. */
export const tokens = mapTokens(c, d);

/** The managed projection is checked by readDshWorkbenchTheme before reaching native tokens. */
export function nativeAppearance(brand, theme) {
  const { light, dark } = theme ?? brandPalettes(brand);
  const font = theme ? (nativeFonts[theme.font] ?? fontFamily) : fontFamily;
  return { tokens: mapTokens(light, dark, font), css: themeVariables(light, dark, font) + appearanceCss };
}

/** Only stable slot anchors are styled; CSS Modules implementation names are deliberately excluded. */
const appearanceCss = `
html[data-mothership-appearance] [data-slot="sidebar"] {
  --dsw-alias-label-primary: var(--ms-on-forest);
  --dsw-alias-label-primary-dimmed: var(--ms-on-forest);
  --dsw-alias-label-primary-inverted: var(--ms-forest);
  --dsw-alias-label-secondary: var(--ms-muted-on-forest);
  --dsw-alias-label-tertiary: var(--ms-muted-on-forest);
  --dsw-alias-label-caption: var(--ms-muted-on-forest);
  --dsw-alias-state-business-primary: var(--ms-accent);
  --dsw-alias-interactive-bg-hover: var(--ms-forest-raised);
  --dsw-alias-interactive-bg-active: var(--ms-forest-selected);
  --dsw-alias-interactive-bg-selected: var(--ms-forest-selected);
  --dsw-specific-sidebar-nav-item-active: var(--ms-forest-selected);
  --dsw-specific-sidebar-nav-item-active-accent: var(--ms-forest-selected);
  --dsw-alias-button-elevated-fill: var(--ms-forest-selected);
  --dsw-alias-button-floating-hover: var(--ms-forest-raised);
  --dsw-alias-border-l3: var(--ms-forest-selected);
  --dsw-focus-ring-color: var(--ms-accent);
}
html[data-mothership-appearance] [data-slot="sidebar.brand.mark"] { color: var(--ms-accent); }
html[data-mothership-appearance] [data-slot="sidebar.brand.name"] { color: var(--ms-on-forest); min-width: 0; }
.ms-dsh-brand-name { display: block; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--ms-font); font-size: 16px; font-weight: 600; letter-spacing: -.3px; }
/* The native hero frame provides positioning and isolates decoration below its content. */
html[data-mothership-appearance] .ms-dsh-theme-scene {
  position: absolute;
  z-index: -1;
  inset-block-start: 0;
  inset-inline: 0;
  inline-size: 100%;
  block-size: auto;
  aspect-ratio: 3 / 1;
  /* Keep the panorama in the upper part of the available space, even in a short window. */
  max-block-size: clamp(0px, calc((100% - 224px) / 2), min(320px, 32dvh));
  object-fit: cover;
  object-position: center;
  mask-image: linear-gradient(to bottom, black 68%, transparent);
  pointer-events: none;
}
html[data-mothership-appearance] .ms-dsh-theme-scene[hidden] { display: none; }
@media (max-width: 720px) {
  html[data-mothership-appearance] .ms-dsh-theme-scene { aspect-ratio: 2.2 / 1; }
}

`;

/** Native index injection supplies matching canvas colors before browser modules arrive. */
export function initialCss(brand) {
  const { light: c, dark: d } = brandPalettes(brand);
  return `${bootMarker}\n${themeVariables(c, d)}\nhtml,body{background:light-dark(${c.paper},${d.paper});--dsw-alias-bg-base:light-dark(${c.paper},${d.paper});--dsh-boot-bg:light-dark(${c.paper},${d.paper});font-family:${fontFamily}}`;
}
