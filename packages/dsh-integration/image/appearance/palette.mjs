import { colors as c, darkColors as d, fontFamily } from "@mothership/ui/theme";

export const packageId = "@mothership/dsh-appearance";
export const bootMarker = "/* mothership-appearance-bootstrap */";
const pair = (light, dark = light) => ({ light, dark });

// DSH owns color-scheme; shared CSS variables must follow it without a second preference store.
const themeVariables = `:root{--ms-font:${fontFamily};${Object.entries(c)
  .map(([name, value]) => `--ms-${name}:light-dark(${value},${d[name]})`).join(";")}}`;

/** Native theme layers retain DSH's durable light/dark/system preference. */
export const tokens = {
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
  "--dsw-alias-label-on-color": pair(c.surface, d["on-brand"]),
  "--dsw-alias-border-l1": pair(c.divider, d.divider),
  "--dsw-alias-border-l2": pair(c.divider, d.divider),
  "--dsw-alias-border-l3": pair(c.border, d.border),
  "--dsw-alias-border-l4": pair(c.border, d.border),
  "--dsw-alias-border-selected": pair(c.brand, d.brand),
  "--dsw-alias-brand-primary": pair(c.brand, d.brand),
  "--dsw-alias-brand-text": pair(c.brand, d.brand),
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
  --dsw-specific-sidebar-nav-item-active: var(--ms-forest-selected);
  --dsw-specific-sidebar-nav-item-active-accent: var(--ms-forest-selected);
  --dsw-alias-button-elevated-fill: var(--ms-forest-selected);
  --dsw-alias-button-floating-hover: var(--ms-forest-raised);
  --dsw-alias-border-l3: var(--ms-forest-selected);
  --dsw-focus-ring-color: var(--ms-accent);
}
html[data-mothership-appearance] [data-slot="sidebar.brand.mark"] { color: var(--ms-accent); }
html[data-mothership-appearance] [data-slot="sidebar.brand.name"] { color: var(--ms-on-forest); }
.ms-dsh-brand-name { font-family: ${fontFamily}; font-size: 16px; font-weight: 600; letter-spacing: -.3px; }
.ms-dsh-console-link { display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; padding: 8px; border-radius: 8px; text-decoration: none; color: var(--ms-muted-on-forest); font-size: 12px; }
.ms-dsh-console-link > svg { flex: none; }
.ms-dsh-account-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ms-dsh-account-return { flex: none; margin-left: auto; }
.ms-dsh-console-link:hover { color: var(--ms-on-forest); background: var(--ms-forest-raised); }
.ms-dsh-console-link:focus-visible { outline: 2px solid var(--ms-accent); outline-offset: 2px; }
.ms-dsh-recovery { min-width: 0; }
.ms-dsh-recovery button, .ms-dsh-restart { border: 0; background: transparent; width: 100%; text-align: left; cursor: pointer; font-family: inherit; }
.ms-dsh-restart:disabled, .ms-dsh-restart-actions button:disabled { opacity: .55; cursor: default; }
.ms-dsh-restart-dialog { box-sizing: border-box; width: min(360px, calc(100vw - 32px)); margin: auto; padding: 20px; border: 1px solid var(--ms-border); border-radius: 12px; background: var(--ms-surface); color: var(--ms-ink); font: 14px/1.5 var(--ms-font); }
.ms-dsh-restart-dialog p { margin: 10px 0; overflow-wrap: anywhere; }
.ms-dsh-restart-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.ms-dsh-restart-actions button { padding: 6px 12px; border: 1px solid var(--ms-border); border-radius: 8px; background: var(--ms-surface); color: var(--ms-ink); cursor: pointer; }
.ms-dsh-restart-actions button:nth-child(2) { background: var(--ms-brand); color: var(--ms-on-brand); }
.ms-dsh-recovery-status { display: block; padding: 4px 8px; color: var(--ms-muted-on-forest); font-size: 12px; overflow-wrap: anywhere; }
`;

/** Native index injection supplies matching canvas colors before browser modules arrive. */
export const bootstrapCss = `${bootMarker}\n${themeVariables}\nhtml,body{background:light-dark(${c.paper},${d.paper});--dsw-alias-bg-base:light-dark(${c.paper},${d.paper});--dsh-boot-bg:light-dark(${c.paper},${d.paper});font-family:${fontFamily}}`;
