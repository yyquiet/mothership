/** Scoped enterprise contributions follow the confirmed prototype and shared appearance tokens. */
export const marketStyles = `
.ms-plugin-market { color:var(--ms-ink,var(--dsw-alias-label-primary)); font:14px/1.6 var(--ms-font,system-ui); min-width:0; overflow-wrap:anywhere; }
.ms-plugin-market:not(.mp-dialog):not(.mp-installed) { width:100%; max-width:1324px; margin-inline:auto; }
.ms-plugin-market * { box-sizing:border-box; }
.ms-plugin-market h2,.ms-plugin-market h3,.ms-plugin-market p { margin:0; }
.ms-plugin-market h2 { font-size:20px; font-weight:600; }
.ms-plugin-market h3 { font-size:17px; font-weight:500; }
.ms-plugin-market p { margin-block:8px; white-space:pre-line; }
.ms-plugin-market button { font:inherit; font-weight:500; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); color:inherit; border-radius:9px; padding:8px 15px; min-height:38px; display:inline-flex; justify-content:center; align-items:center; gap:8px; cursor:pointer; }
.ms-plugin-market button:hover { background:var(--ms-subtle,var(--dsw-alias-bg-layer-3)); }
.ms-plugin-market button:disabled { opacity:.6; cursor:default; }
.ms-plugin-market .mp-primary { background:var(--ms-brand,var(--dsw-alias-brand-primary)); border-color:var(--ms-brand,var(--dsw-alias-brand-primary)); color:var(--ms-on-brand,var(--dsw-alias-label-on-color)); }
.ms-plugin-market .mp-primary:hover { background:var(--ms-brand-hover,var(--dsw-alias-brand-primary)); }
.ms-plugin-market .mp-link { background:transparent; border-color:transparent; color:var(--ms-brand,var(--dsw-alias-brand-primary)); padding:0; min-height:30px; }
.ms-plugin-market .mp-link:hover { background:transparent; text-decoration:underline; }
.ms-plugin-market :focus-visible { outline:2px solid var(--ms-info,var(--dsw-focus-ring-color)); outline-offset:3px; }
.ms-plugin-market input,.ms-plugin-market textarea { font:inherit; color:inherit; background:var(--ms-field,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:8px; padding:9px 11px; min-height:38px; max-width:100%; }
.ms-plugin-market input[readonly] { color:var(--ms-muted,var(--dsw-alias-label-secondary)); background:var(--ms-paper,var(--dsw-alias-bg-layer-1)); }
.ms-plugin-market input:disabled,.ms-plugin-market textarea:disabled { opacity:.7; }
.ms-plugin-market small,.ms-plugin-market .mp-package,.ms-plugin-market .mp-help { color:var(--ms-muted,var(--dsw-alias-label-secondary)); font-size:12px; font-weight:400; }
.ms-plugin-market .mp-mono,.ms-plugin-market .mp-hash { font-family:ui-monospace,monospace; }
.ms-plugin-market .mp-diagnostic { margin-top:20px; padding:18px; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:10px; background:var(--ms-warning-bg,var(--dsw-alias-bg-layer-2)); }
.ms-plugin-market .mp-diagnostic-title,.ms-plugin-market .mp-diagnostic-meta,.ms-plugin-market .mp-diagnostic-actions { display:flex; align-items:center; gap:10px; }
.ms-plugin-market .mp-diagnostic-title { align-items:flex-start; }
.ms-plugin-market .mp-diagnostic .mp-diagnostic-title h3 { margin:0; font-size:16px; }
.ms-plugin-market .mp-diagnostic-title>svg { color:var(--ms-warning,var(--dsw-alias-label-secondary)); flex-shrink:0; margin-top:3px; }
.ms-plugin-market .mp-diagnostic-meta { flex-wrap:wrap; margin-block:12px; font-size:12px; }
.ms-plugin-market .mp-diagnostic-meta>span { color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-diagnostic-meta code { min-width:0; overflow-wrap:anywhere; }
.ms-plugin-market .mp-diagnostic-label { display:block; margin-top:14px; }
.ms-plugin-market .mp-diagnostic ol { margin:8px 0 16px; padding-left:20px; }
.ms-plugin-market .mp-diagnostic li+li { margin-top:6px; }
.ms-plugin-market .mp-diagnostic-actions { flex-wrap:wrap; }
.ms-plugin-market .mp-diagnostic-manual { display:grid; gap:8px; margin-top:14px; font-size:12px; }
.ms-plugin-market .mp-diagnostic-manual textarea { width:100%; font-size:12px; }
.ms-plugin-market .mp-tools,.ms-plugin-market .mp-foot,.ms-plugin-market .mp-heading,.ms-plugin-market .mp-record,.ms-plugin-market.mp-installed { display:flex; align-items:center; flex-wrap:wrap; gap:12px; }
.ms-plugin-market .mp-tools>label,.ms-plugin-market .mp-tools>h3,.ms-plugin-market .mp-foot>span { margin-inline-end:auto; }
.ms-plugin-market .mp-tools { margin-block:12px 20px; }
.ms-plugin-market .mp-toolbar { margin-block:0 22px; }
.ms-plugin-market .mp-toolbar>label { display:flex; align-items:center; gap:8px; width:300px; max-width:100%; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); background:var(--ms-field,var(--dsw-alias-bg-layer-1)); border-radius:8px; padding:0 11px; }
.ms-plugin-market .mp-toolbar input { border:0; background:transparent; min-width:0; width:100%; padding-inline:0; outline-offset:0; }
.ms-plugin-market .mp-toolbar>span { font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-cards { display:grid; gap:20px; grid-template-columns:repeat(2,minmax(0,1fr)); }
.ms-plugin-market .mp-card { background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:14px; padding:23px; }
.ms-plugin-market .mp-heading { align-items:flex-start; gap:14px; flex-wrap:nowrap; }
.ms-plugin-market .mp-heading>div { min-width:0; }
.ms-plugin-market .mp-heading .mp-package { font-size:11px; margin-top:5px; }
.ms-plugin-market .mp-icon { display:grid; place-items:center; width:52px; height:52px; flex-shrink:0; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); background:var(--ms-subtle,var(--dsw-alias-bg-layer-3)); color:var(--ms-brand,var(--dsw-alias-brand-primary)); border-radius:12px; }
.ms-plugin-market .mp-heading>.mp-tag { margin-inline-start:auto; }
.ms-plugin-market .mp-description { color:var(--ms-muted,var(--dsw-alias-label-secondary)); font-size:13px; margin:18px 0; min-height:42px; }
.ms-plugin-market .mp-meta { display:flex; align-items:center; flex-wrap:wrap; gap:14px; font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-receipt { font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); margin:12px 0 0; }
.ms-plugin-market .mp-tag { font-size:12px; font-weight:400; padding:2px 8px; border-radius:5px; display:inline-flex; align-items:center; white-space:nowrap; background:var(--ms-subtle,var(--dsw-alias-bg-layer-3)); color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-tag-success { color:var(--ms-success,var(--dsw-alias-brand-primary)); background:var(--ms-info-bg,var(--dsw-alias-bg-layer-3)); }
.ms-plugin-market .mp-tag-warning { color:var(--ms-warning,var(--dsw-alias-label-secondary)); background:var(--ms-warning-bg,var(--dsw-alias-bg-layer-3)); }
.ms-plugin-market .mp-tag-error { color:var(--ms-error,var(--dsw-alias-label-primary)); background:var(--ms-error-bg,var(--dsw-alias-bg-layer-3)); }
.ms-plugin-market .mp-foot { margin-block-start:20px; padding-block-start:18px; border-block-start:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market .mp-foot>.mp-link { margin-inline-end:auto; }
.ms-plugin-market .mp-foot>small { margin-inline-end:auto; }
/* A definite width lets narrow cards keep usable controls without the minimum height widening the grid. */
.ms-plugin-market .mp-catalog-card { width:100%; aspect-ratio:5/3; min-width:0; min-height:260px; display:flex; flex-direction:column; padding:20px; overflow:hidden; }
.ms-plugin-market .mp-catalog-card .mp-heading { flex:none; flex-wrap:nowrap; gap:12px; }
.ms-plugin-market .mp-catalog-card .mp-heading>div { flex:1; }
.ms-plugin-market .mp-catalog-card .mp-icon { width:44px; height:44px; }
.ms-plugin-market .mp-catalog-card .mp-heading h3,.ms-plugin-market .mp-catalog-card .mp-package,.ms-plugin-market .mp-catalog-card .mp-receipt { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ms-plugin-market .mp-catalog-card .mp-heading>.mp-tag { margin:0 0 0 auto; flex-shrink:0; }
.ms-plugin-market .mp-catalog-card .mp-description { flex:0 1 auto; min-height:0; max-height:3.2em; margin:10px 0; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.ms-plugin-market .mp-catalog-card .mp-meta { flex:none; flex-wrap:nowrap; gap:12px; white-space:nowrap; margin-top:auto; }
.ms-plugin-market .mp-catalog-card .mp-meta>span:first-child { flex-shrink:0; }
.ms-plugin-market .mp-catalog-card .mp-meta>span:last-child { overflow:hidden; text-overflow:ellipsis; }
.ms-plugin-market .mp-catalog-card .mp-receipt { flex:none; margin:6px 0 0; }
.ms-plugin-market .mp-catalog-card .mp-foot { flex:none; margin-top:12px; padding-top:12px; }
.ms-plugin-market .mp-feedback { padding:18px; display:flex; align-items:center; gap:12px; }
.ms-plugin-market .mp-notice { display:flex; align-items:flex-start; gap:10px; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:9px; padding:12px 15px; background:var(--ms-info-bg,var(--dsw-alias-bg-layer-3)); font-size:13px; }
.ms-plugin-market .mp-notice>svg { flex-shrink:0; color:var(--ms-info,var(--dsw-alias-brand-primary)); margin-top:2px; }
.ms-plugin-market .mp-notice strong { font-weight:500; }
.ms-plugin-market .mp-notice p { margin:3px 0 0; font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-section-title { font-size:17px; font-weight:500; margin:28px 0 17px; }
.ms-plugin-market .mp-section-heading { display:flex; align-items:center; justify-content:space-between; gap:16px; margin:28px 0 17px; }
.ms-plugin-market .mp-section-heading .mp-section-title { margin:0; }
.ms-plugin-market .mp-empty { text-align:center; padding:55px 22px; border:1px dashed var(--ms-border,var(--dsw-alias-border-l3)); border-radius:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-empty-glyph { font-size:28px; line-height:1.3; margin-bottom:12px; color:var(--ms-brand,var(--dsw-alias-brand-primary)); }
.ms-plugin-market .mp-empty h3 { font-size:16px; color:var(--ms-ink,var(--dsw-alias-label-primary)); margin:0 0 8px; font-weight:500; }
.ms-plugin-market .mp-empty p { font-size:13px; margin:0; }
.ms-plugin-market .mp-author { margin:0 0 28px; }
.ms-plugin-market .mp-project { display:flex; align-items:center; flex-wrap:wrap; gap:18px; border:1px dashed var(--ms-border,var(--dsw-alias-border-l3)); border-radius:10px; padding:20px; background:var(--ms-paper,var(--dsw-alias-bg-layer-1)); }
.ms-plugin-market .mp-project-icon { color:var(--ms-brand,var(--dsw-alias-brand-primary)); display:flex; }
.ms-plugin-market .mp-project-summary { flex:1; min-width:160px; }
.ms-plugin-market .mp-project-summary strong { font-weight:500; }
.ms-plugin-market .mp-project-summary small { display:block; margin-top:3px; }
.ms-plugin-market .mp-checks { display:flex; gap:14px; flex-wrap:wrap; font-size:12px; color:var(--ms-success,var(--dsw-alias-brand-primary)); margin-top:14px; }
.ms-plugin-market .mp-author-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:20px; margin-top:24px; }
.ms-plugin-market .mp-author-grid label { display:grid; align-content:start; gap:7px; min-width:0; font-size:13px; font-weight:500; }
.ms-plugin-market .mp-wide { grid-column:1/-1; }
.ms-plugin-market .mp-author-grid input,.ms-plugin-market .mp-author-grid textarea { width:100%; font-size:14px; font-weight:400; }
.ms-plugin-market .mp-author-grid textarea { min-height:100px; resize:vertical; }
.ms-plugin-market .mp-author .mp-foot { margin-top:24px; padding-top:21px; gap:16px; justify-content:space-between; }
.ms-plugin-market .mp-record-list { padding-block:0; }
.ms-plugin-market .mp-record { padding:19px 0; border-bottom:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); gap:18px; }
.ms-plugin-market .mp-record:last-child { border-bottom:0; }
.ms-plugin-market .mp-record-summary { flex:1; min-width:0; }
.ms-plugin-market .mp-record-summary strong { font-weight:500; }
.ms-plugin-market .mp-record-summary p { font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); margin:5px 0 0; }
.ms-plugin-market .mp-legend { font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); margin:20px 0; }
.ms-plugin-market.mp-dialog { position:fixed; box-sizing:border-box; color:var(--ms-ink,var(--dsw-alias-label-primary)); background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); padding:0; overflow:hidden; }
.ms-plugin-market.mp-dialog::backdrop { background:color-mix(in srgb,var(--ms-forest,var(--dsw-alias-label-primary)) 44%,transparent); backdrop-filter:blur(2px); }
.ms-plugin-market.mp-drawer { inset:0; margin:0 0 0 auto; border:0; border-inline-start:1px solid var(--ms-border,var(--dsw-alias-border-l3)); width:min(880px,100vw); max-width:100vw; height:100dvh; max-height:100dvh; }
.ms-plugin-market.mp-confirm { inset:0; margin:auto; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:16px; width:min(500px,calc(100vw - 32px)); max-height:calc(100dvh - 40px); }
.ms-plugin-market .mp-frame { display:flex; flex-direction:column; max-height:inherit; }
.ms-plugin-market.mp-drawer>.mp-frame { height:100%; }
.ms-plugin-market .mp-body { min-height:0; overflow-y:auto; padding:24px 26px; }
.ms-plugin-market .mp-body h3 { margin:24px 0 14px; }
.ms-plugin-market .mp-body h3:first-child { margin-top:0; }
.ms-plugin-market .mp-frame>header,.ms-plugin-market .mp-frame>footer { display:flex; justify-content:space-between; align-items:center; flex-shrink:0; gap:20px; padding:22px 26px; border-bottom:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market .mp-dialog-heading { min-width:0; }
.ms-plugin-market .mp-dialog-heading h2 { font-size:19px; }
.ms-plugin-market .mp-dialog-heading p { font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); margin:5px 0 0; }
.ms-plugin-market .mp-frame>header>button { flex-shrink:0; min-width:30px; min-height:30px; padding:4px; background:transparent; border-color:transparent; }
.ms-plugin-market .mp-frame>footer { justify-content:flex-end; padding:18px 26px; gap:12px; border:0; border-top:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market.mp-drawer>.mp-frame>.mp-body { flex:1; }
.ms-plugin-market.mp-confirm>.mp-frame>header { padding:24px 24px 0; border-bottom:0; }
.ms-plugin-market.mp-confirm>.mp-frame>.mp-body { padding:18px 24px 24px; }
.ms-plugin-market.mp-confirm>.mp-frame>footer { padding:16px 24px; gap:10px; flex-wrap:wrap; }
.ms-plugin-market .mp-install-facts { display:grid; grid-template-columns:auto minmax(0,1fr); gap:10px 18px; margin:18px 0; font-size:13px; }
.ms-plugin-market .mp-install-facts dt { color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-install-facts dd { margin:0; }
.ms-plugin-market .mp-history article { background:var(--ms-paper,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:12px; padding:16px; margin-block:12px; }
.ms-plugin-market .mp-history article>span { margin-inline-start:8px; font-size:12px; color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-history button[aria-pressed=true] { color:var(--ms-brand,var(--dsw-alias-brand-primary)); border-color:currentColor; }
.ms-plugin-market .mp-limit-section { margin-bottom:24px; }
.ms-plugin-market .mp-limit-section h3 { font-size:13px; font-weight:500; margin:0 0 10px; }
.ms-plugin-market .mp-limits { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin:0; padding:14px 16px; border:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); border-radius:10px; background:var(--ms-paper,var(--dsw-alias-bg-layer-1)); }
.ms-plugin-market .mp-limits dt { color:var(--ms-muted,var(--dsw-alias-label-secondary)); font-size:12px; }
.ms-plugin-market .mp-limits dd { margin:4px 0 0; font-size:15px; font-weight:500; white-space:nowrap; font-variant-numeric:tabular-nums; }
.ms-plugin-market .mp-projects { display:grid; gap:12px; margin:0 0 20px; }
.ms-plugin-market .mp-project-option { justify-content:flex-start; text-align:start; gap:14px; padding:16px; background:var(--ms-paper,var(--dsw-alias-bg-layer-1)); }
.ms-plugin-market .mp-project-option>svg { color:var(--ms-brand,var(--dsw-alias-brand-primary)); flex-shrink:0; }
.ms-plugin-market .mp-project-option>span { min-width:0; }
.ms-plugin-market .mp-project-option strong,.ms-plugin-market .mp-project-option small { display:block; }
.ms-plugin-market .mp-project-option strong { font-weight:500; }
.ms-plugin-market .mp-project-option small { margin-top:3px; white-space:normal; overflow-wrap:anywhere; }
.ms-plugin-market .mp-files { list-style:none; padding:12px 16px; margin:0; background:var(--ms-paper,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:10px; font-size:12px; }
.ms-plugin-market .mp-files li { display:flex; align-items:flex-start; gap:16px; justify-content:space-between; padding-block:6px; }
.ms-plugin-market .mp-files code { min-width:0; overflow-wrap:anywhere; }
.ms-plugin-market .mp-files small { white-space:nowrap; }
@media(max-width:1100px) { .ms-plugin-market .mp-cards { grid-template-columns:1fr; } }
@media(max-width:850px) { .ms-plugin-market .mp-author-grid { gap:17px; } }
@media(max-width:540px) {
  .ms-plugin-market .mp-card { padding:18px; }
  .ms-plugin-market .mp-card.mp-record-list { padding-block:0; }
  .ms-plugin-market .mp-toolbar>label { width:100%; flex-basis:100%; }
  .ms-plugin-market .mp-heading { flex-wrap:wrap; gap:12px; }
  .ms-plugin-market .mp-icon { width:46px; height:46px; }
  .ms-plugin-market .mp-heading h3 { font-size:16px; }
  .ms-plugin-market .mp-heading>.mp-tag { margin-left:58px; margin-top:-6px; }
  .ms-plugin-market .mp-description { font-size:12px; min-height:0; }
  .ms-plugin-market .mp-author-grid { grid-template-columns:1fr; }
  .ms-plugin-market .mp-project { padding:16px; gap:12px; }
  .ms-plugin-market .mp-project>button { width:100%; }
  .ms-plugin-market .mp-author .mp-foot { align-items:flex-start; flex-direction:column; }
  .ms-plugin-market .mp-author .mp-foot>button { width:100%; }
  .ms-plugin-market .mp-frame>header { padding:18px; }
  .ms-plugin-market .mp-dialog-heading h2 { font-size:17px; }
  .ms-plugin-market .mp-body { padding:20px 18px; }
  .ms-plugin-market .mp-frame>footer { padding:15px 18px; gap:9px; flex-wrap:wrap; }
  .ms-plugin-market.mp-confirm>.mp-frame>header { padding:20px 18px 0; }
  .ms-plugin-market.mp-confirm>.mp-frame>.mp-body { padding:16px 18px 20px; }
  .ms-plugin-market.mp-confirm>.mp-frame>footer { padding:15px 18px; }
  .ms-plugin-market .mp-limits { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .ms-plugin-market .mp-record { align-items:flex-start; gap:11px; }
  .ms-plugin-market .mp-record-summary { min-width:150px; }
}

.ms-plugin-market .mp-history-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px;margin-block:16px 28px}
.ms-plugin-market .mp-history-grid article{display:flex;flex-direction:column;gap:8px;min-width:0}
.ms-plugin-market .mp-history-grid code,.ms-plugin-market .mp-component code{overflow-wrap:anywhere}
.ms-plugin-market .mp-history-option{display:block;width:100%;text-align:left;margin-block:10px;overflow-wrap:anywhere;white-space:normal}
.ms-plugin-market .mp-mode{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
.ms-plugin-market .mp-source{display:flex;flex-direction:column;gap:8px;margin-block:12px}
.ms-plugin-market .mp-check-row{display:flex;align-items:flex-start;gap:10px;padding-block:8px}
.ms-plugin-market .mp-check-row input[type=checkbox]{width:18px;height:18px;flex:none;margin-top:4px;accent-color:var(--ms-brand)}
.ms-plugin-market .mp-check-row span,.ms-plugin-market .mp-component{display:flex;flex-direction:column;gap:4px;min-width:0;overflow-wrap:anywhere}
.ms-plugin-market .mp-component{border-bottom:1px solid var(--ms-divider);padding-block:12px}
.ms-plugin-market .mp-step-label{color:var(--ms-brand);font-weight:600}
.ms-plugin-market .mp-issues{display:grid;gap:14px}
.ms-plugin-market details{margin-block:16px}.ms-plugin-market summary{cursor:pointer;font-weight:600}
`;
