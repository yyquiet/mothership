import { colors as c, fontFamily, themeVariables } from "@mothership/ui/theme";

export const packageId = "@mothership/dsh-appearance";
export const bootMarker = "/* mothership-appearance-bootstrap */";
const pair = (light, dark = light) => ({ light, dark });

/** Native theme layers retain DSH's durable light/dark/system preference. */
export const tokens = {
  "--dsw-alias-bg-base": pair(c.paper, c.forest),
  "--dsw-alias-bg-layer-1": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-bg-layer-2": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-bg-layer-3": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-bg-overlay": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-bg-module-platform": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-label-primary": pair(c.ink, c["on-forest"]),
  "--dsw-alias-label-primary-dimmed": pair(c.ink, c["on-forest"]),
  "--dsw-alias-label-primary-bluish": pair(c.ink, c["on-forest"]),
  "--dsw-alias-label-secondary": pair(c.muted, c["muted-on-forest"]),
  "--dsw-alias-label-tertiary": pair(c.placeholder, c["muted-on-forest"]),
  "--dsw-alias-label-caption": pair(c.muted, c["muted-on-forest"]),
  "--dsw-alias-label-on-color": pair(c.surface, c.forest),
  "--dsw-alias-border-l1": pair(c.divider, c["forest-selected"]),
  "--dsw-alias-border-l2": pair(c.divider, c["forest-selected"]),
  "--dsw-alias-border-l3": pair(c.border, c["forest-selected"]),
  "--dsw-alias-border-l4": pair(c.border, c["forest-selected"]),
  "--dsw-alias-border-selected": pair(c.brand, c.accent),
  "--dsw-alias-brand-primary": pair(c.brand, c.accent),
  "--dsw-alias-brand-text": pair(c.brand, c.accent),
  "--dsw-alias-brand-primary-new-colorprimary-new-color": pair(c.brand, c.accent),
  "--dsw-alias-state-business-primary": pair(c.brand, c.accent),
  "--dsw-alias-state-business-tertiary": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-state-success-primary": pair(c.success, c.accent),
  "--dsw-alias-state-warn-primary": pair(c.warning, "var(--dsw-static-amber-400)"),
  "--dsw-alias-state-error-primary": pair(c.error, "var(--dsw-static-red-400)"),
  "--dsw-alias-interactive-bg-hover": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-interactive-bg-active": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-interactive-bg-selected": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-button-primary-fill": pair(c.brand, c.accent),
  "--dsw-alias-button-primary-hover": pair(c["brand-hover"], c["muted-on-forest"]),
  "--dsw-alias-button-elevated-fill": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-button-floating-fill": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-button-floating-hover": pair(c.paper, c["forest-selected"]),
  "--dsw-alias-button-info-fill": pair(c.brand, c.accent),
  "--dsw-alias-button-info-hover": pair(c["brand-hover"], c["muted-on-forest"]),
  "--dsw-alias-card-fill": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-card-fill-hover": pair(c.paper, c["forest-selected"]),
  "--dsw-alias-card-tile-fill": pair(c.subtle, c["forest-selected"]),
  "--dsw-alias-settings-card-fill": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-settings-card-stroke": pair(c.divider, c["forest-selected"]),
  "--dsw-specific-sidebar-fill": pair(c.forest),
  "--dsw-specific-bubble": pair(c.subtle, c["forest-selected"]),
  "--dsw-specific-bubble-highlight": pair(c.subtle, c["forest-selected"]),
  "--dsw-specific-input-major": pair(c.surface, c["forest-raised"]),
  "--dsw-menu-surface-fill": pair(c.surface, c["forest-raised"]),
  "--dsw-specific-menu": pair(c.surface, c["forest-raised"]),
  "--dsw-alias-menu-group-header-fill": pair(c.paper, c["forest-raised"]),
  "--dsw-alias-menu-icon": pair(c.muted, c["muted-on-forest"]),
  "--dsw-focus-ring-color": pair(c.brand, c.accent),
  "--dsw-radius-sm": pair("8px"),
  "--dsw-radius-md": pair("12px"),
  "--dsw-radius-lg": pair("16px"),
  "--dsh-font-family-text-default": pair(fontFamily),
};

/** Only stable slot anchors are styled; CSS Modules implementation names are deliberately excluded. */
export const appearanceCss = `${themeVariables}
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
  --dsw-alias-button-elevated-fill: var(--ms-forest-selected);
  --dsw-alias-button-floating-hover: var(--ms-forest-raised);
  --dsw-alias-border-l3: var(--ms-forest-selected);
  --dsw-focus-ring-color: var(--ms-accent);
}
html[data-mothership-appearance] [data-slot="sidebar.brand.mark"] { color: var(--ms-accent); }
html[data-mothership-appearance] [data-slot="sidebar.brand.name"] { color: var(--ms-on-forest); }
.ms-dsh-brand-name { font-family: ${fontFamily}; font-size: 16px; font-weight: 600; letter-spacing: -.3px; }
.ms-dsh-console-link { display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 8px; text-decoration: none; color: var(--ms-muted-on-forest); font-size: 12px; }
.ms-dsh-console-link:hover { color: var(--ms-on-forest); background: var(--ms-forest-raised); }
.ms-dsh-console-link:focus-visible { outline: 2px solid var(--ms-accent); outline-offset: 2px; }
`;

/** Native index injection supplies matching canvas colors before browser modules arrive. */
export const bootstrapCss = `${bootMarker}\n${themeVariables}\nhtml,body{background:light-dark(${c.paper},${c.forest});font-family:${fontFamily}}`;
