/** Styles the approved resource panel within DSH's native shell and shared theme. */
export const resourceStyles = `
.ms-dsh-resources, .ms-dsh-resource-dialog {
  color: var(--ms-ink, var(--dsw-alias-label-primary));
  font: 14px/1.6 var(--ms-font, var(--dsh-font-family-text-default, system-ui));
}
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) * { box-sizing: border-box; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) :where(h1,h2,h3,h4,p,dl,dd,pre) { margin: 0; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) :where(button,input,select) { font: inherit; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) :focus-visible { outline: 2px solid var(--ms-brand, var(--dsw-focus-ring-color)); outline-offset: 3px; }
.ms-dsh-resources { flex: 1 1 auto; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; background: var(--ms-paper, var(--dsw-alias-bg-base)); container: mothership-resource-panel / inline-size; }
.ms-dsh-resources .msr-topbar { min-height: 64px; padding: 0 36px; border-block-end: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ms-dsh-resources .msr-crumb { display: flex; gap: 12px; align-items: center; min-width: 0; font-size: 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-crumb span:first-child { overflow-wrap: anywhere; }
.ms-dsh-resources .msr-crumb span:last-child { color: var(--ms-ink, var(--dsw-alias-label-primary)); white-space: nowrap; }
.ms-dsh-resources .msr-page { max-inline-size: 1160px; margin-inline: auto; padding: 36px 40px 24px; }
.ms-dsh-resources .msr-top, .ms-dsh-resources .msr-list-heading, .ms-dsh-resources .msr-card-header, .ms-dsh-resource-dialog .msr-dialog-top { display: flex; align-items: center; justify-content: space-between; gap: 12px 18px; }
.ms-dsh-resources .msr-top { margin-block-end: 25px; }
.ms-dsh-resources .msr-eyebrow { font-size: 10px; letter-spacing: 1.9px; font-weight: 600; color: var(--ms-muted, var(--dsw-alias-label-secondary)); margin-block-end: 8px; }
.ms-dsh-resources h1 { font-size: 28px; line-height: 1.3; letter-spacing: -.6px; font-weight: 600; }
.ms-dsh-resources h2 { font-size: 18px; font-weight: 600; }
.ms-dsh-resources h3, .ms-dsh-resource-dialog h3 { font-size: 14px; font-weight: 600; }
.ms-dsh-resources h1:focus, .ms-dsh-resource-dialog h2:focus { outline: none; }
.ms-dsh-resources .msr-intro { font-size: 13px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); margin-block-start: 6px; }
.ms-dsh-resources .msr-refresh-controls { display: flex; align-items: center; gap: 9px; flex: none; }
.ms-dsh-resources .msr-refresh-controls > span { font-size: 11px; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-muted { font-size: 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); overflow-wrap: anywhere; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-block-size: 34px; max-inline-size: 100%; padding: 5px 10px; border: 1px solid var(--ms-border, var(--dsw-alias-border-l3)); border-radius: 8px; color: var(--ms-ink, var(--dsw-alias-label-primary)); background: var(--ms-surface, var(--dsw-alias-bg-layer-1)); text-align: start; cursor: pointer; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-button svg { flex: none; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-button:hover:not(:disabled), :where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-button[aria-pressed=true] { background: var(--ms-subtle, var(--dsw-alias-interactive-bg-hover)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-button:disabled { opacity: .66; cursor: default; }
.ms-dsh-resources .msr-return, .ms-dsh-resources .msr-refresh { border: 0; background: transparent; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-return { padding: 6px 0; font-size: 12px; white-space: nowrap; }
.ms-dsh-resources .msr-refresh { padding: 8px; width: 34px; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-tag { display: inline-block; padding: 1px 5px; border-radius: 4px; font-size: 11px; font-weight: 400; color: var(--ms-muted, var(--dsw-alias-label-secondary)); background: var(--ms-subtle, var(--dsw-alias-bg-layer-3)); overflow-wrap: anywhere; }
.ms-dsh-resources .msr-status { display: inline-flex; gap: 5px; align-items: center; font-size: 11px; font-weight: 400; color: var(--ms-success, var(--dsw-alias-state-success-primary)); white-space: nowrap; }
.ms-dsh-resources .msr-status[data-tone=error] { color: var(--ms-error, var(--dsw-alias-state-error-primary)); }
.ms-dsh-resources .msr-status[data-tone=warning] { color: var(--ms-warning, var(--dsw-alias-state-warn-primary)); }
.ms-dsh-resources .msr-dot { width: 5px; height: 5px; flex: none; background: currentColor; border-radius: 50%; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-notice { padding: 12px 14px; margin-block: 12px 19px; border-radius: 9px; color: var(--ms-warning, var(--dsw-alias-state-warn-primary)); background: var(--ms-warning-bg, var(--dsw-alias-bg-layer-3)); font-size: 12px; overflow-wrap: anywhere; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-notice[data-tone=error] { color: var(--ms-error, var(--dsw-alias-state-error-primary)); background: var(--ms-error-bg, var(--dsw-alias-bg-layer-3)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-placeholder { display: grid; justify-items: center; text-align: center; gap: 10px; padding: 48px 20px; overflow-wrap: anywhere; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-placeholder p { max-width: 340px; font-size: 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-tabs { display: flex; gap: 27px; border-block-end: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); margin-block-end: 26px; overflow-x: auto; }
.ms-dsh-resources .msr-tabs button { flex: none; min-block-size: 0; padding: 12px 0 14px; border: 0; border-block-end: 2px solid transparent; border-radius: 0; background: transparent; color: var(--ms-muted, var(--dsw-alias-label-secondary)); font-size: 14px; white-space: nowrap; gap: 8px; }
.ms-dsh-resources .msr-tabs button:hover { background: transparent; color: var(--ms-brand, var(--dsw-alias-brand-primary)); }
.ms-dsh-resources .msr-tabs [aria-selected=true] { color: var(--ms-brand, var(--dsw-alias-brand-primary)); border-block-end-color: var(--ms-brand, var(--dsw-alias-brand-primary)); font-weight: 600; }
.ms-dsh-resources .msr-counter { font-size: 11px; font-weight: 400; line-height: 19px; border-radius: 5px; padding: 0 5px; background: var(--ms-subtle, var(--dsw-alias-bg-layer-3)); }
.ms-dsh-resources .msr-pair { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 18px; }
.ms-dsh-resources .msr-skeleton { background: var(--ms-subtle, var(--dsw-alias-bg-layer-3)); border-radius: 8px; }
.ms-dsh-resources .msr-skeleton-card { height: 190px; margin-block-end: 22px; }
.ms-dsh-resources .msr-skeleton-line { height: 18px; width: 35%; margin-block-end: 22px; }
.ms-dsh-resources .msr-card { min-width: 0; padding: 22px 24px; background: var(--ms-surface, var(--dsw-alias-bg-layer-1)); border: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); border-radius: 14px; }
.ms-dsh-resources .msr-budget-card { background: var(--ms-subtle, var(--dsw-alias-bg-layer-3)); border-color: var(--ms-border, var(--dsw-alias-border-l3)); }
.ms-dsh-resources .msr-card h2 { font-size: 13px; font-weight: 500; }
.ms-dsh-resources .msr-card > .msr-muted { font-size: 11px; margin-block-start: 3px; }
.ms-dsh-resources .msr-card .msr-placeholder { padding: 24px 0; justify-items: start; text-align: start; }
.ms-dsh-resources .msr-amount { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; margin-block: 22px 18px; }
.ms-dsh-resources .msr-amount strong { font-size: 34px; line-height: 1.3; letter-spacing: -1px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ms-dsh-resources .msr-currency-symbol { font-size: 20px; font-weight: 400; margin-inline-end: 3px; }
.ms-dsh-resources .msr-amount > span { font-size: 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-metrics { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; font-size: 12px; }
.ms-dsh-resources .msr-metrics strong { font-weight: 400; }
.ms-dsh-resources .msr-card progress { display: block; appearance: none; width: 100%; height: 5px; margin-block: 9px 13px; border: 0; border-radius: 3px; overflow: hidden; background: var(--ms-border, var(--dsw-alias-border-l3)); accent-color: var(--ms-brand, var(--dsw-alias-brand-primary)); }
.ms-dsh-resources progress::-webkit-progress-bar { background: var(--ms-border, var(--dsw-alias-border-l3)); }
.ms-dsh-resources progress::-webkit-progress-value { background: var(--ms-brand, var(--dsw-alias-brand-primary)); border-radius: 3px; }
.ms-dsh-resources progress::-moz-progress-bar { background: var(--ms-brand, var(--dsw-alias-brand-primary)); }
.ms-dsh-resources .msr-budget-card > div > .msr-muted { font-size: 11px; margin-block-start: 3px; }
.ms-dsh-resources .msr-usage-metrics { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-usage-metrics > div { display: flex; gap: 5px; font-size: 12px; }
.ms-dsh-resources .msr-usage-metrics dd { color: var(--ms-ink, var(--dsw-alias-label-primary)); font-weight: 500; font-variant-numeric: tabular-nums; }
.ms-dsh-resources .msr-pending-note { display: flex; align-items: flex-start; gap: 6px; font-size: 11px; color: var(--ms-warning, var(--dsw-alias-state-warn-primary)); margin-block-start: 15px; }
.ms-dsh-resources .msr-pending-note svg { flex: none; margin-block-start: 2px; }
.ms-dsh-resources .msr-breakdown { border: 0; padding: 0; min-block-size: 0; color: var(--ms-brand, var(--dsw-alias-brand-primary)); background: transparent; font-size: 12px; margin-block: 22px 25px; }
.ms-dsh-resources .msr-breakdown[aria-expanded=true] svg { transform: rotate(90deg); }
.ms-dsh-resources .msr-usage > .msr-pair:last-child:not(:first-child) { margin-block-end: 26px; }
.ms-dsh-resources .msr-buckets { min-width: 0; overflow-x: auto; }
.ms-dsh-resources .msr-buckets table { width: 100%; font-size: 12px; border-collapse: collapse; margin-block-start: 8px; }
.ms-dsh-resources .msr-buckets :where(th,td) { text-align: start; padding: 10px 0; border-block-end: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); overflow-wrap: anywhere; }
.ms-dsh-resources .msr-buckets th { color: var(--ms-muted, var(--dsw-alias-label-secondary)); font-weight: 400; }
.ms-dsh-resources .msr-buckets :where(th,td):last-child { text-align: end; white-space: nowrap; }
.ms-dsh-resources .msr-buckets td span { display: block; font-size: 11px; }
.ms-dsh-resources .msr-list-heading { margin-block-end: 16px; }
.ms-dsh-resources .msr-list-heading > div { min-width: 0; overflow-wrap: anywhere; }
.ms-dsh-resources .msr-list-heading .msr-search { flex: none; }
.ms-dsh-resources .msr-list-heading p { margin-block-start: 4px; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-search { display: inline-flex; align-items: center; gap: 8px; width: 236px; min-width: 0; max-width: 100%; border: 1px solid var(--ms-border, var(--dsw-alias-border-l3)); border-radius: 8px; padding: 7px 10px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); background: var(--ms-field, var(--dsw-alias-bg-layer-1)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-search:focus-within { outline: 2px solid var(--ms-brand, var(--dsw-focus-ring-color)); outline-offset: 1px; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-search svg { flex: none; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-search input { font-size: 12px; width: 100%; min-width: 0; padding: 0; border: 0; outline: none; background: transparent; color: var(--ms-ink, var(--dsw-alias-label-primary)); }
.ms-dsh-resources .msr-list { background: var(--ms-surface, var(--dsw-alias-bg-layer-1)); border: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); border-radius: 14px; overflow: hidden; }
.ms-dsh-resources .msr-resource-row { display: flex; align-items: center; flex-wrap: wrap; min-width: 0; }
.ms-dsh-resources .msr-resource-row + .msr-resource-row { border-block-start: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); }
.ms-dsh-resources .msr-resource { flex: 1; min-width: 0; display: grid; grid-template-columns: auto minmax(0,1fr) auto; align-items: center; gap: 15px; padding: 20px; border: 0; text-align: start; color: inherit; background: transparent; cursor: pointer; }
.ms-dsh-resources .msr-resource-actions { display: flex; align-items: center; gap: 16px; padding-inline-end: 20px; }
.ms-dsh-resources .msr-row-detail { border: 0; background: transparent; padding: 4px; min-block-size: 30px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-agent-usage { flex-basis: 100%; display: flex; align-items: baseline; gap: 6px 10px; flex-wrap: wrap; padding: 0 20px 16px 77px; color: var(--ms-brand, var(--dsw-alias-brand-primary)); font-size: 11px; }
.ms-dsh-resources .msr-agent-usage .msr-button { padding: 0; min-block-size: 0; font-size: 11px; color: var(--ms-brand, var(--dsw-alias-brand-primary)); border: 0; background: transparent; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-preference-compact { display: flex; gap: 12px; align-items: center; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-preference-state { font-size: 11px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); white-space: nowrap; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-preference-state[data-enabled=true] { color: var(--ms-success, var(--dsw-alias-state-success-primary)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-switch { position: relative; width: 38px; height: 22px; border: 0; border-radius: 20px; padding: 0; background: var(--ms-border, var(--dsw-alias-border-l3)); flex-shrink: 0; cursor: pointer; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-switch[aria-checked=true] { background: var(--ms-switch-track, var(--dsw-alias-brand-primary)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-switch > span { display: block; position: absolute; inset-block-start: 3px; inset-inline-start: 3px; width: 16px; height: 16px; border-radius: 50%; background: var(--ms-switch-thumb, var(--dsw-alias-switch-thumb)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-switch[aria-checked=true] > span { inset-inline-start: 19px; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-switch:disabled { opacity: .6; cursor: default; }
.ms-dsh-resources .msr-preference-explanation { display: flex; gap: 10px; align-items: flex-start; padding: 13px 16px; margin-block-end: 24px; border: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); border-radius: 9px; color: var(--ms-info, var(--dsw-alias-label-secondary)); background: var(--ms-info-bg, var(--dsw-alias-bg-layer-3)); font-size: 12px; }
.ms-dsh-resources .msr-preference-explanation strong { display: block; font-weight: 500; margin-block-end: 2px; }
.ms-dsh-resources .msr-preference-explanation svg { flex-shrink: 0; margin-block-start: 2px; }
.ms-dsh-resources .msr-preference-notice { color: var(--ms-muted, var(--dsw-alias-label-secondary)); font-size: 12px; margin-block: 0 16px; }
.ms-dsh-resources .msr-filters { display: flex; align-items: center; gap: 5px; margin-block-end: 14px; }
.ms-dsh-resources .msr-filters .msr-button { font-size: 12px; min-block-size: 30px; border-color: transparent; background: transparent; padding: 3px 11px; }
.ms-dsh-resources .msr-filters .msr-button[aria-pressed=true] { border-color: var(--ms-border, var(--dsw-alias-border-l3)); background: var(--ms-subtle, var(--dsw-alias-bg-layer-3)); color: var(--ms-brand, var(--dsw-alias-brand-primary)); }
.ms-dsh-resources .msr-filters > span { margin-inline-start: auto; font-size: 11px; }
.ms-dsh-resource-dialog .msr-preference-card { margin-block: 24px; padding: 16px; border: 1px solid var(--ms-border, var(--dsw-alias-border-l3)); border-radius: 10px; background: var(--ms-paper, var(--dsw-alias-bg-base)); display: flex; align-items: center; justify-content: space-between; gap: 20px; }
.ms-dsh-resource-dialog .msr-preference-card .msr-muted { margin-block-start: 5px; }
.ms-dsh-resource-dialog .msr-knowledge-capabilities { padding: 0; margin: 0 0 12px; list-style: none; display: grid; gap: 8px; }
.ms-dsh-resource-dialog .msr-knowledge-capabilities li { padding: 10px 12px; background: var(--ms-paper, var(--dsw-alias-bg-base)); border-radius: 7px; font-size: 12px; }
.ms-dsh-resource-dialog .msr-dependency-name > .msr-muted { display: block; margin-block-start: 3px; }
.ms-dsh-resources .msr-resource:disabled { cursor: default; }
.ms-dsh-resources .msr-resource:hover:not(:disabled) { background: var(--ms-paper, var(--dsw-alias-interactive-bg-hover)); }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-resource-icon { display: grid; place-items: center; width: 42px; height: 42px; flex: none; border: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); border-radius: 11px; background: var(--ms-paper, var(--dsw-alias-bg-base)); color: var(--ms-brand, var(--dsw-alias-brand-primary)); }
.ms-dsh-resources .msr-resource-text { display: grid; gap: 3px; min-width: 0; }
.ms-dsh-resources .msr-resource-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 14px; overflow-wrap: anywhere; }
.ms-dsh-resources .msr-resource-title strong { font-weight: 500; }
:where(.ms-dsh-resources,.ms-dsh-resource-dialog) .msr-description { font-size: 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); overflow-wrap: anywhere; }
.ms-dsh-resources .msr-resource-meta { display: flex; flex-wrap: wrap; gap: 10px; margin-block-start: 3px; font-size: 11px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); overflow-wrap: anywhere; }
.ms-dsh-resources .msr-row-state { display: grid; gap: 5px; justify-items: end; }
.ms-dsh-resources .msr-row-state .msr-muted { font-size: 11px; }
.ms-dsh-resources .msr-list-count { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 12px; font-size: 11px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); padding-block-start: 11px; }
.ms-dsh-resources .msr-page-foot { display: flex; align-items: flex-start; gap: 7px; margin-block-start: 30px; font-size: 11px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resources .msr-page-foot svg { flex: none; margin-block-start: 2px; }
.ms-dsh-resource-dialog { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(550px,100%); height: 100dvh; max-height: none; max-width: none; padding: 0; overflow: hidden; border: 0; border-inline-start: 1px solid var(--ms-border, var(--dsw-alias-border-l3)); background: var(--ms-surface, var(--dsw-alias-bg-overlay)); box-shadow: -12px 0 50px color-mix(in srgb,var(--ms-ink, var(--dsw-alias-label-primary)) 9%,transparent); }
.ms-dsh-resource-dialog::backdrop { background: color-mix(in srgb,var(--ms-ink, var(--dsw-alias-label-primary)) 23%,transparent); }
.ms-dsh-resource-dialog .msr-dialog-frame { display: flex; flex-direction: column; height: 100%; }
.ms-dsh-resource-dialog .msr-dialog-top { padding: max(20px,env(safe-area-inset-top)) 24px 20px; border-block-end: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); }
.ms-dsh-resource-dialog .msr-dialog-top > .msr-button:not(.msr-icon-button) { border: 0; padding: 0; background: transparent; font-size: 12px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resource-dialog .msr-icon-button { padding: 4px; width: 34px; }
.ms-dsh-resource-dialog .msr-dialog-content { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 28px 28px max(30px,env(safe-area-inset-bottom)); }
.ms-dsh-resource-dialog .msr-detail-heading { display: flex; align-items: center; gap: 14px; margin-block-end: 22px; }
.ms-dsh-resource-dialog .msr-detail-heading h2 { font-size: 22px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-detail-heading p { margin-block-start: 3px; }
.ms-dsh-resource-dialog .msr-dialog-content > .msr-description { font-size: 13px; line-height: 1.8; margin-block-end: 22px; }
.ms-dsh-resource-dialog .msr-version { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 12px; }
.ms-dsh-resource-dialog .msr-version select { max-width: 65%; padding: 5px 7px; border: 1px solid var(--ms-border, var(--dsw-alias-border-l3)); border-radius: 6px; background: var(--ms-field, var(--dsw-alias-bg-layer-1)); color: inherit; }
.ms-dsh-resource-dialog .msr-preview-note { padding: 12px 14px; background: var(--ms-paper, var(--dsw-alias-bg-base)); border-radius: 8px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); font-size: 12px; line-height: 1.8; margin-block: 12px 20px; }
.ms-dsh-resource-dialog .msr-detail-section { padding-block: 22px; border-block-start: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); }
.ms-dsh-resource-dialog .msr-detail-section h3 { margin-block-end: 12px; }
.ms-dsh-resource-dialog .msr-detail-section > .msr-muted { margin-block-end: 8px; }
.ms-dsh-resource-dialog .msr-fields > div { display: grid; grid-template-columns: 100px minmax(0,1fr); gap: 13px; font-size: 12px; margin-block-end: 13px; }
.ms-dsh-resource-dialog .msr-fields > div:last-child { margin-block-end: 0; }
.ms-dsh-resource-dialog .msr-fields dt { color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resource-dialog .msr-fields dd { overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-tree { padding-inline-start: 12px; margin-block: 8px; list-style-type: none; }
.ms-dsh-resource-dialog .msr-tree li + li { margin-block-start: 6px; }
.ms-dsh-resource-dialog .msr-tree .msr-button { justify-content: start; font: 11px var(--dsh-font-family-mono,ui-monospace,monospace); padding: 7px 9px; background: var(--ms-paper, var(--dsw-alias-bg-base)); }
.ms-dsh-resource-dialog .msr-tree .msr-button[aria-pressed=true] { border-color: var(--ms-brand, var(--dsw-alias-brand-primary)); color: var(--ms-brand, var(--dsw-alias-brand-primary)); }
.ms-dsh-resource-dialog .msr-tree .msr-button span { overflow-wrap: anywhere; }
.ms-dsh-resource-dialog :where(.msr-tree,.msr-tool) summary { cursor: pointer; overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-file { margin-block-start: 12px; }
.ms-dsh-resource-dialog .msr-file-path { display: flex; flex-wrap: wrap; gap: 6px; font-size: 12px; margin-block-end: 8px; overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-extension-form, .ms-dsh-resource-dialog .msr-extension-form label { display: grid; gap: 10px; min-width: 0; overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-extension-form input { min-width: 0; padding: 9px; color: inherit; border-radius: 7px; border: 1px solid var(--ms-border, var(--dsw-alias-border-l3)); background: var(--ms-field, var(--dsw-alias-bg-layer-1)); }
.ms-dsh-resource-dialog .msr-extension-form button { justify-self: start; }
.ms-dsh-resource-dialog .msr-code { max-height: 55vh; overflow: auto; overscroll-behavior: contain; padding: 14px; border: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); border-radius: 8px; background: var(--ms-paper, var(--dsw-alias-bg-base)); font: 12px/1.9 var(--dsh-font-family-mono,ui-monospace,monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-tool { border-block-end: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); padding-block: 12px; font-size: 12px; }
.ms-dsh-resource-dialog .msr-tool summary { font-family: var(--dsh-font-family-mono,ui-monospace,monospace); }
.ms-dsh-resource-dialog .msr-tool :where(p,h4,pre) { margin-block-start: 8px; }
.ms-dsh-resource-dialog .msr-tool h4 { font-size: 12px; font-weight: 500; }
.ms-dsh-resource-dialog .msr-tool p { color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resource-dialog .msr-dependency { width: 100%; justify-content: start; gap: 10px; padding: 12px 0; border: 0; border-block-end: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); border-radius: 0; background: transparent; font-size: 13px; }
.ms-dsh-resource-dialog .msr-dependency-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ms-dsh-resource-dialog .msr-dependency .msr-tag { flex: none; }
.ms-dsh-resource-dialog .msr-dependency-kind { min-width: 40px; text-align: center; }
.ms-dsh-resource-dialog .msr-dependency-version { margin-inline-start: auto; }
.ms-dsh-resource-dialog .msr-detail-footer { display: flex; align-items: flex-start; gap: 7px; padding-block-start: 20px; border-block-start: 1px solid var(--ms-divider, var(--dsw-alias-border-l1)); font-size: 11px; color: var(--ms-muted, var(--dsw-alias-label-secondary)); }
.ms-dsh-resource-dialog .msr-detail-footer svg { flex: none; margin-block-start: 2px; }
@container mothership-resource-panel (max-width: 820px) {
  .ms-dsh-resources .msr-page { padding: 28px 24px 24px; }
  .ms-dsh-resources .msr-refresh-controls > span { display: none; }
  .ms-dsh-resources .msr-pair { gap: 12px; }
  .ms-dsh-resources .msr-card { padding: 19px; }
}
@container mothership-resource-panel (max-width: 560px) {
  .ms-dsh-resources .msr-topbar { min-height: 56px; padding-inline: 14px; }
  .ms-dsh-resources .msr-crumb { gap: 8px; font-size: 11px; }
  .ms-dsh-resources .msr-return { font-size: 11px; }
  .ms-dsh-resources .msr-page { padding: 24px 16px; }
  .ms-dsh-resources .msr-top { align-items: flex-start; margin-block-end: 18px; gap: 10px; }
  .ms-dsh-resources h1 { font-size: 24px; }
  .ms-dsh-resources .msr-intro { font-size: 12px; max-width: 225px; }
  .ms-dsh-resources .msr-eyebrow { font-size: 9px; }
  .ms-dsh-resources .msr-tabs { gap: 22px; margin-block-end: 20px; }
  .ms-dsh-resources .msr-tabs button { font-size: 13px; gap: 6px; }
  .ms-dsh-resources .msr-pair { grid-template-columns: minmax(0,1fr); }
  .ms-dsh-resources .msr-card { padding: 20px; }
  .ms-dsh-resources .msr-amount { margin-block-start: 18px; }
  .ms-dsh-resources .msr-amount strong { font-size: 32px; }
  .ms-dsh-resources .msr-list-heading { align-items: stretch; flex-direction: column; gap: 12px; }
  .ms-dsh-resources .msr-list-heading h2 { font-size: 17px; }
  .ms-dsh-resources .msr-search { width: 100%; padding: 9px 11px; }
  .ms-dsh-resources .msr-search input { font-size: 16px; }
  .ms-dsh-resources .msr-resource { grid-template-columns: auto minmax(0,1fr) auto; gap: 10px; padding: 16px 12px; }
  .ms-dsh-resources .msr-resource { flex-basis: 100%; }
  .ms-dsh-resources .msr-resource-actions { width: 100%; justify-content: flex-end; padding: 0 12px 14px 58px; }
  .ms-dsh-resources .msr-resource-actions:not(:has(.msr-preference-compact)), .ms-dsh-resources .msr-row-detail { display: none; }
  .ms-dsh-resources .msr-agent-usage { padding: 0 12px 15px 58px; }
  .ms-dsh-resources .msr-filters .msr-button { padding-inline: 8px; }
  .ms-dsh-resources .msr-filters > span { font-size: 10px; }
  .ms-dsh-resources .msr-resource > .msr-row-state { grid-column: 2; grid-row: 2; justify-self: stretch; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 5px; }
  .ms-dsh-resources .msr-resource > svg { grid-column: 3; grid-row: 1; }
  .ms-dsh-resources .msr-resource-icon { width: 36px; height: 36px; border-radius: 9px; }
  .ms-dsh-resources .msr-resource-title { font-size: 13px; }
  .ms-dsh-resources .msr-list-count { font-size: 10px; }
}
@media (max-width: 600px) {
  .ms-dsh-resource-dialog { width: 100%; border-inline-start: 0; }
  .ms-dsh-resource-dialog .msr-dialog-top { padding: max(14px,env(safe-area-inset-top)) 16px 14px; }
  .ms-dsh-resource-dialog .msr-dialog-content { padding: 24px 20px; }
  .ms-dsh-resource-dialog .msr-detail-heading h2 { font-size: 20px; }
  .ms-dsh-resource-dialog .msr-fields > div { grid-template-columns: 80px minmax(0,1fr); gap: 12px; }
  .ms-dsh-resource-dialog .msr-version select { max-width: 60%; font-size: 12px; }
}
`;
