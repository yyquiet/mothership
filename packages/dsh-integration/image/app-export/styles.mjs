/** Use the available width of the native plugins tab, including when a DSH side panel is open. */
export const exportStyles = `
.ms-plugin-market.ms-export:not(.mp-dialog) { container:export / inline-size; max-width:1036px; padding-block:12px 32px; }
.ms-export svg { flex:none; }
.ms-export .me-heading,.ms-export .me-line,.ms-export .me-item,.ms-export .me-filters { display:flex; align-items:center; gap:12px; justify-content:space-between; }
.ms-export .me-heading { margin-bottom:26px; }
.ms-export .me-heading h2 { font-size:23px; letter-spacing:-.4px; }
.ms-export .me-heading p { color:var(--ms-muted); font-size:13px; margin:5px 0 0; }
.ms-export .me-history,.ms-export .mp-link { font-size:13px; flex:none; }
.ms-export .me-active { color:var(--ms-brand); }
.ms-export .me-columns { display:grid; grid-template-columns:minmax(0,1fr) 308px; gap:36px; align-items:start; }
.ms-export .me-info { flex:1; min-width:0; }
.ms-export .me-info>small { display:block; }
.ms-export .me-fields { display:grid; grid-template-columns:minmax(0,1.65fr) minmax(0,1fr); gap:16px; }
.ms-export .mp-field { margin:0 0 16px; }
.ms-export .mp-field input,.ms-export .mp-field textarea { font-size:14px; }
.ms-export .mp-field textarea { min-height:57px; padding-block:6px; }
.ms-export .mp-field [aria-invalid=true] { border-color:var(--ms-error); }
.ms-export [aria-invalid=true]+small { color:var(--ms-error); }
.ms-export .me-main>.me-line { margin:24px 0 10px; }
.ms-export .me-filters { gap:15px; margin-bottom:12px; }
.ms-export .me-search { position:relative; flex:1; min-width:0; }
.ms-export .me-search svg { position:absolute; left:12px; top:50%; transform:translateY(-50%); color:var(--ms-muted); }
.ms-export .me-search input { font-size:13px; width:100%; padding:7px 12px 7px 37px; }
.ms-export .mp-component-option { gap:13px; align-items:center; padding:12px 15px; min-height:64px; margin-bottom:8px; }
.ms-export .mp-component-option strong { font-size:14px; font-weight:600; }
.ms-export .mp-component-option input[type=checkbox] { margin:0; }
.ms-export .mp-component-option.is-selected { border-color:color-mix(in srgb,var(--ms-brand) 42%,var(--ms-border)); }
.ms-export .mp-component-option:not(:has(:disabled)):hover { border-color:var(--ms-brand); }
.ms-export .mp-component-option:has(:disabled) { cursor:default; }
.ms-export .me-blocked { background:var(--ms-field); color:var(--ms-muted); }
.ms-export .me-mini,.ms-export .me-mobile-count { display:none; }
.ms-export .me-state { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--ms-muted); }
.ms-export .me-state:before { content:""; width:6px; height:6px; border-radius:50%; background:var(--ms-placeholder); }
.ms-export .me-on:before { background:var(--ms-success); }
.ms-export .me-blocked .me-state:before { display:none; }
.ms-export .me-reason { margin-top:5px; }
.ms-export .me-blocked .me-state,.ms-export .me-reason { color:var(--ms-warning); }
.ms-export .me-side { position:sticky; top:16px; }
.ms-export .mp-selection-summary { position:static; padding:0; border-radius:14px; }
.ms-export .me-card { padding:20px; }
.ms-export .me-hero { position:relative; margin:-20px -20px 15px; padding:19px 20px 15px; border-radius:14px 14px 0 0; background:linear-gradient(114deg,var(--ms-paper) 15%,var(--ms-info-bg)); font-weight:500; }
.ms-export .me-count { display:flex; align-items:baseline; gap:7px; margin-top:5px; }
.ms-export .mp-selection-count { font-size:32px; line-height:1.18; letter-spacing:-1px; }
.ms-export .me-art { position:absolute; right:0; top:0; height:100%; width:49%; }
.ms-export .me-product { display:block; font-size:16px; font-weight:600; }
.ms-export .me-details { display:grid; gap:13px; margin:16px 0; padding:16px 0; border-block:1px solid var(--ms-divider); }
.ms-export .me-details>div { display:flex; align-items:baseline; justify-content:space-between; gap:12px; font-size:13px; }
.ms-export .me-details dt { color:var(--ms-muted); flex:none; }
.ms-export .me-details dd { text-align:right; margin:0; }
.ms-export .me-tip,.ms-export .me-retention,.ms-export .me-banner { display:flex; gap:8px; align-items:flex-start; font-size:12px; color:var(--ms-muted); line-height:1.7; }
.ms-export :is(.me-tip,.me-retention,.me-banner) svg { margin-top:2px; }
.ms-export .me-retention { padding:14px 12px; }
.ms-export .me-footer { display:flex; flex-direction:column; gap:10px; align-items:center; padding:0 20px 18px; text-align:center; }
.ms-export .me-footer .mp-primary { min-height:42px; width:100%; font-weight:600; order:-1; }
.ms-export .me-banner { border-radius:10px; padding:12px 15px; background:var(--ms-info-bg); color:inherit; font-size:13px; margin-bottom:18px; }
.ms-export .me-banner svg { color:var(--ms-success); }
.ms-export .me-description { margin-bottom:18px; white-space:pre-wrap; }
.ms-export .me-list { margin:4px 0 20px; padding:0; list-style:none; }
.ms-export .me-list li,.ms-export .me-item { padding-block:14px; border-bottom:1px solid var(--ms-divider); }
.ms-export .me-number { width:24px; height:24px; border-radius:7px; background:var(--ms-subtle); display:grid; place-items:center; font-size:12px; color:var(--ms-muted); }
.ms-export .me-hash { font-size:12px; margin-top:6px; color:var(--ms-muted); }
.ms-export .me-list .me-hash { margin-left:36px; }
.ms-export .me-hash summary { cursor:pointer; }
.ms-export .me-hash code { display:block; overflow-wrap:anywhere; margin-top:6px; }
.ms-export .me-notes { padding:15px; border:1px solid var(--ms-border); border-radius:10px; font-size:13px; }
.ms-export .me-notes>strong,.ms-export .me-download { display:inline-flex; gap:8px; align-items:center; }
.ms-export .me-notes p { color:var(--ms-muted); }
.ms-export .mp-check-row { display:flex; align-items:flex-start; gap:10px; margin-top:14px; cursor:pointer; }
.ms-export .me-recent.mp-confirm { width:min(545px,calc(100vw - 28px)); max-height:84dvh; }
.ms-export .me-recent .mp-frame>footer { background:var(--ms-paper); padding-block:12px; }
.ms-export .me-recent .mp-frame>footer .me-line { width:100%; }
.ms-export .me-item { flex-wrap:wrap; }
.ms-export .me-item:last-child { border:0; }
.ms-export .me-item .me-info { flex:1 1 180px; }
.ms-export .me-item .mp-meta { margin-top:5px; gap:5px; }
.ms-export .me-ready { background:var(--ms-info-bg); color:var(--ms-success); }
.ms-export .me-failed { background:var(--ms-error-bg); color:var(--ms-error); }
.ms-export .me-item progress { width:100%; accent-color:var(--ms-brand); }
.ms-export .me-download { color:var(--ms-brand); font-weight:500; font-size:13px; min-height:36px; }
.ms-export .mp-diagnostic { margin:10px 0; }
@container export (max-width:920px) {
 .ms-export .me-columns { grid-template-columns:minmax(0,1fr) 275px; gap:22px; }
 .ms-export .mp-component-option { padding:11px 12px; gap:10px; }
}
@container export (max-width:720px) {
 .ms-export .me-columns { grid-template-columns:100%; gap:14px; }
 .ms-export .me-heading { margin-bottom:20px; align-items:flex-start; }
 .ms-export .me-heading h2 { font-size:21px; }
 .ms-export .me-history { padding:5px 9px; min-height:34px; flex-wrap:wrap; }
 .ms-export .me-fields { grid-template-columns:minmax(0,1.4fr) minmax(0,1fr); gap:12px; }
 .ms-export .me-side,.ms-export .mp-selection-summary { display:contents; }
 .ms-export .me-card { border:1px solid var(--ms-border); border-radius:14px; background:var(--ms-paper); }
 .ms-export .me-retention { padding:0; }
 .ms-export .me-footer { position:sticky; bottom:0; z-index:2; order:1; flex-flow:row wrap; justify-content:space-between; background:var(--ms-surface); border-top:1px solid var(--ms-border); padding:11px 0 calc(11px + env(safe-area-inset-bottom)); }
 .ms-export .me-footer .mp-primary { width:auto; order:0; padding-inline:12px; }
 .ms-export .me-mobile-count { display:block; font-size:12px; color:var(--ms-muted); }
 .ms-export .me-mobile-count strong { font-size:20px; color:var(--ms-brand); }
 .ms-export .me-hint { display:none; }
 .ms-export .me-footer:has(.mp-primary:disabled) .me-hint { display:block; width:100%; }
}
@container export (max-width:480px) {
 .ms-export .me-heading { display:grid; grid-template-columns:1fr auto; gap:8px; }
 .ms-export .me-heading>div { display:contents; }
 .ms-export .me-heading p { grid-column:1/-1; grid-row:2; margin:0; }
 .ms-export .me-history { grid-column:2; grid-row:1; max-width:165px; }
 .ms-export .mp-component-option { align-items:flex-start; }
 .ms-export .mp-component-option input[type=checkbox] { margin-top:2px; }
 .ms-export .mp-component-option strong { font-size:13px; }
 .ms-export .mp-component-option small,.ms-export .mp-field small { font-size:11px; }
 .ms-export .me-state { display:none; }
 .ms-export .me-mini { display:inline; }
 .ms-export .me-filters { gap:9px; }
}
`;
