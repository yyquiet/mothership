import { brandPalettes, colors as c, darkColors as d, fontFamily } from "@mothership/ui/theme";

export const packageId = "@mothership/dsh-appearance";
export const bootMarker = "/* mothership-appearance-bootstrap */";
const pair = (light, dark = light) => ({ light, dark });

// DSH owns color-scheme; shared CSS variables must follow it without a second preference store.
const themeVariables = (c, d) => `:root{--ms-font:${fontFamily};${Object.entries(c)
  .map(([name, value]) => `--ms-${name}:light-dark(${value},${d[name]})`).join(";")}}`;

/** Native theme layers retain DSH's durable light/dark/system preference. */
const mapTokens = (c, d) => ({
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
});

/** Default native mappings remain available before a gateway reply. */
export const tokens = mapTokens(c, d);

/** Brand strings are never interpolated into native styles or token tables. */
export function nativeAppearance(brand) {
  const { light, dark } = brandPalettes(brand);
  return { tokens: mapTokens(light, dark), css: themeVariables(light, dark) + appearanceCss };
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
.ms-dsh-brand-name { display: block; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ${fontFamily}; font-size: 16px; font-weight: 600; letter-spacing: -.3px; }
.ms-dsh-console-link { display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; padding: 8px; border-radius: 8px; text-decoration: none; color: var(--ms-muted-on-forest); font-size: 12px; }
.ms-dsh-console-link > svg { flex: none; }
.ms-dsh-account-lines { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; gap: 3px; text-align: left; }
.ms-dsh-account-name, .ms-dsh-workbench-name { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ms-dsh-workbench-label { display: flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%;
  white-space: nowrap; color: var(--ms-muted-on-forest); line-height: 1.4; }
.ms-dsh-workbench-label svg { flex: none; width: 13px; height: 13px; }
.ms-dsh-workbench-kind { flex: none; }
.ms-dsh-footer { flex: 1; min-width: 0; display: flex; flex-direction: column; border-top: 1px solid var(--ms-forest-selected); padding-top: 5px; }
.ms-dsh-end-icon { flex: none; margin-left: auto; width: 14px; }
.ms-dsh-account-trigger { width: 100%; border: 0; background: transparent; font-family: inherit; cursor: pointer; color: var(--ms-on-forest); }
.ms-dsh-avatar { display: grid; place-items: center; width: 26px; height: 26px; flex: none; border-radius: 50%; background: var(--ms-accent); color: var(--ms-on-accent); font-weight: 600; }
.ms-dsh-account:has(:popover-open) .ms-dsh-account-trigger { background: var(--ms-forest-raised); }
.ms-dsh-account:has(:popover-open) .ms-dsh-account-trigger .ms-dsh-end-icon { transform: rotate(180deg); }
.ms-dsh-account-menu { position: fixed; inset: auto; margin: 0; padding: 5px; box-sizing: border-box; max-width: calc(100vw - 16px); border: 1px solid var(--ms-border); border-radius: 10px; background: var(--ms-surface); color: var(--ms-ink); box-shadow: 0 6px 22px color-mix(in srgb, var(--ms-forest) 20%, transparent); font: 13px/1.5 var(--ms-font); }
.ms-dsh-menu-org { padding: 5px 9px 7px; margin-bottom: 3px; border-bottom: 1px solid var(--ms-divider); color: var(--ms-muted); overflow-wrap: anywhere; }
.ms-dsh-account-menu :is(a,button) { display: flex; box-sizing: border-box; align-items: center; gap: 10px; padding: 8px 9px; width: 100%; border: 0; border-radius: 7px; background: transparent; color: var(--ms-ink); text-decoration: none; font: inherit; cursor: pointer; }
.ms-dsh-account-menu :is(a,button):hover { background: var(--ms-subtle); }
@media (pointer: coarse) { .ms-dsh-account-menu :is(a,button), .ms-dsh-account-trigger, .ms-dsh-recovery button { min-height: 44px; } }
.ms-dsh-console-link:hover { color: var(--ms-on-forest); background: var(--ms-forest-raised); }
.ms-dsh-console-link:focus-visible { outline: 2px solid var(--ms-accent); outline-offset: 2px; }
.ms-dsh-recovery { min-width: 0; margin-bottom: 4px; }
.ms-dsh-recovery button { border: 0; background: var(--ms-forest-raised); color: var(--ms-on-forest); width: 100%; text-align: left; cursor: pointer; font-family: inherit; }
.ms-dsh-recovery button:hover { background: var(--ms-forest-selected); }
.ms-dsh-offline-icon { width: 26px; color: color-mix(in srgb, var(--ms-warning), var(--ms-on-forest) 45%); }
.ms-dsh-restart:disabled, .ms-dsh-restart-actions button:disabled { opacity: .55; cursor: default; }
.ms-dsh-restart-dialog { box-sizing: border-box; width: min(360px, calc(100vw - 32px)); margin: auto; padding: 20px; border: 1px solid var(--ms-border); border-radius: 12px; background: var(--ms-surface); color: var(--ms-ink); font: 14px/1.5 var(--ms-font); }
.ms-dsh-restart-dialog p { margin: 10px 0; overflow-wrap: anywhere; }
.ms-dsh-restart-progress { height: 4px; margin-top: 16px; border-radius: 4px; background: repeating-linear-gradient(100deg, var(--ms-brand) 0 10px, var(--ms-subtle) 10px 20px); }
.ms-dsh-restart-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.ms-dsh-restart-actions button { padding: 6px 12px; border: 1px solid var(--ms-border); border-radius: 8px; background: var(--ms-surface); color: var(--ms-ink); cursor: pointer; }
.ms-dsh-restart-actions button:nth-child(2) { background: var(--ms-brand); color: var(--ms-on-brand); }
.ms-dsh-recovery-status { display: block; padding: 4px 8px; color: var(--ms-muted-on-forest); font-size: 12px; overflow-wrap: anywhere; }
`;

/** Native index injection supplies matching canvas colors before browser modules arrive. */
export const bootstrapCss = `${bootMarker}\n${themeVariables(c, d)}\nhtml,body{background:light-dark(${c.paper},${d.paper});--dsw-alias-bg-base:light-dark(${c.paper},${d.paper});--dsh-boot-bg:light-dark(${c.paper},${d.paper});font-family:${fontFamily}}`;
