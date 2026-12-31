import { submissionStyles } from "./submission-styles.mjs";

const compactAuthor = `
 .ms-plugin-market .mp-history-grid{grid-template-columns:1fr}.ms-plugin-market .mp-history-card{gap:10px;padding:18px}.ms-plugin-market .mp-history-icon{display:none}
 .ms-plugin-market .mp-author-steps{padding:0 16px 16px}.ms-plugin-market .mp-author-step{font-size:12px;gap:5px;white-space:normal;overflow-wrap:anywhere}.ms-plugin-market .mp-author-step:after{margin:0 7px}.ms-plugin-market .mp-step-number{width:23px;height:23px}
 .ms-plugin-market.mp-author-drawer>.mp-frame>header{padding:18px 16px 16px}.ms-plugin-market.mp-author-drawer>.mp-frame>.mp-body,.ms-plugin-market.mp-submission-drawer>.mp-frame>.mp-body{padding:20px 16px 26px}
 .ms-plugin-market.mp-author-drawer>.mp-frame>footer,.ms-plugin-market.mp-submission-drawer>.mp-frame>footer{padding:13px 16px;gap:8px;flex-wrap:nowrap}
 .ms-plugin-market .mp-author-footer-actions{gap:8px}.ms-plugin-market .mp-author-footer-actions>button{padding:8px 10px;min-height:40px;font-size:12px;white-space:nowrap}.ms-plugin-market .mp-footer-help{display:none}
 .ms-plugin-market .mp-compose-layout{grid-template-columns:1fr;gap:12px}.ms-plugin-market .mp-selection-summary{position:static;order:-1;padding:12px 14px}.ms-plugin-market .mp-selection-summary ul{display:none}.ms-plugin-market .mp-selection-count{font-size:20px}.ms-plugin-market .mp-selection-summary p{display:inline-block;margin-right:10px}.ms-plugin-market .mp-selection-summary .mp-summary-version{margin-top:5px}
 .ms-plugin-market .mp-mode-option{padding:12px}.ms-plugin-market .mp-mode-option strong{font-size:13px}.ms-plugin-market .mp-mode-option small{font-size:11px}.ms-plugin-market .mp-mode-choice{gap:8px}
 .ms-plugin-market .mp-version-fields{grid-template-columns:minmax(0,1fr) 102px;gap:12px}.ms-plugin-market .mp-version-fields input{font-size:12px}
 .ms-plugin-market .mp-author-facts>div{grid-template-columns:76px minmax(0,1fr);gap:10px}.ms-plugin-market .mp-target-option{padding:12px}.ms-plugin-market .mp-check-result,.ms-plugin-market .mp-review-component{align-items:flex-start}.ms-plugin-market .mp-check-result>.mp-tag,.ms-plugin-market .mp-review-component>.mp-tag{white-space:normal;text-align:center;max-width:84px;flex-shrink:0}
 .ms-plugin-market .mp-author-checks{padding:12px}.ms-plugin-market .mp-author-heading .mp-section-title{font-size:19px}
 .ms-plugin-market.mp-inline>.mp-frame>footer{flex-wrap:wrap}
 .ms-plugin-market.mp-inline .mp-author-grid:not(.mp-version-fields),.ms-plugin-market.mp-inline .mp-source-code-facts{grid-template-columns:1fr}
 .ms-plugin-market.mp-inline .mp-directory-summary{flex-wrap:wrap}
`;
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
.ms-plugin-market.mp-installed { display:inline-flex; flex:none; }
.ms-plugin-market .mp-enterprise-tag { min-height:28px; padding:3px 9px; border-radius:6px; border-color:var(--ms-border); background:var(--ms-info-bg); color:var(--ms-success); font-size:12px; white-space:nowrap; }
.ms-plugin-market .mp-enterprise-info { position:fixed; inset:auto; margin:0; width:340px; max-width:calc(100vw - 24px); max-height:calc(100dvh - 24px); overflow:auto; padding:16px; border:1px solid var(--ms-border); border-radius:12px; background:var(--ms-surface); color:var(--ms-ink); box-shadow:0 8px 28px color-mix(in srgb,var(--ms-ink) 15%,transparent); }
.ms-plugin-market .mp-enterprise-info>strong { font-size:14px; font-weight:600; }
.ms-plugin-market .mp-enterprise-info dl { display:grid; gap:12px; margin:16px 0; font-size:13px; }
.ms-plugin-market .mp-enterprise-info dl>div { display:grid; grid-template-columns:72px minmax(0,1fr); gap:12px; }
.ms-plugin-market .mp-enterprise-info dt { color:var(--ms-muted); }
.ms-plugin-market .mp-enterprise-info dd { margin:0; overflow-wrap:anywhere; }
.ms-plugin-market .mp-enterprise-info ul { list-style:none; padding:0; margin:0; }
.ms-plugin-market .mp-enterprise-info li+li { margin-top:6px; }
.ms-plugin-market .mp-enterprise-help { margin:12px 0 0; padding-top:12px; border-top:1px solid var(--ms-divider); color:var(--ms-muted); font-size:12px; }
.ms-plugin-market .mp-enterprise-info .mp-feedback { padding:12px 0; flex-wrap:wrap; }
.ms-plugin-market .mp-foot { margin-block-start:20px; padding-block-start:18px; border-block-start:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market .mp-foot>.mp-link { margin-inline-end:auto; }
.ms-plugin-market .mp-foot>small { margin-inline-end:auto; }
/* A definite width lets narrow cards keep usable controls without the minimum height widening the grid. */
.ms-plugin-market .mp-catalog-card { width:100%; aspect-ratio:5/3; min-width:0; min-height:260px; display:flex; flex-direction:column; padding:20px; overflow:hidden; }
.ms-plugin-market .mp-catalog-card:has(.mp-foot [role="status"], .mp-receipt + .mp-receipt) { aspect-ratio:auto; }
.ms-plugin-market .mp-catalog-card .mp-receipt + .mp-receipt { white-space:normal; overflow-wrap:anywhere; }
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

/* Authoring contributes a scoped work drawer without replacing the native plugin shell. */
.ms-plugin-market .mp-row{display:flex;align-items:center;gap:10px;min-width:0}
.ms-plugin-market .mp-wrap{flex-wrap:wrap}.ms-plugin-market .mp-spread{justify-content:space-between}
.ms-plugin-market .mp-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.ms-plugin-market .mp-author-heading{align-items:flex-start;margin-top:0}
.ms-plugin-market .mp-author-heading>button{flex-shrink:0}
.ms-plugin-market .mp-author-history>.mp-section-heading{margin-top:26px}
.ms-plugin-market .mp-history-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-block:16px 30px}
.ms-plugin-market .mp-history-card{display:flex;flex-direction:column;align-items:flex-start;gap:14px;padding:20px;min-width:0}
.ms-plugin-market .mp-history-card h3{font-size:16px;font-weight:600}
.ms-plugin-market .mp-history-card p{margin:4px 0}
.ms-plugin-market .mp-history-icon{width:42px;height:42px;display:grid;place-items:center;border:1px solid var(--ms-border);background:var(--ms-paper);border-radius:11px;color:var(--ms-brand)}
.ms-plugin-market .mp-history-actions{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:auto;padding-top:8px}
/* Native dialogs make the background inert but do not remove its scrollbar. */
html:has(.ms-plugin-market.mp-dialog[open]){overflow:hidden}
.ms-plugin-market.mp-author-drawer,.ms-plugin-market.mp-submission-drawer{width:min(900px,100%);max-width:100%}
.ms-plugin-market.mp-author-drawer .mp-frame>header{padding-bottom:18px;border-bottom:0}
.ms-plugin-market .mp-author-steps{display:flex;flex:none;gap:0;padding:0 28px 20px;border-bottom:1px solid var(--ms-divider)}
.ms-plugin-market .mp-author-step{display:flex;align-items:center;gap:8px;flex:1;min-width:0;font-size:13px;color:var(--ms-muted);white-space:nowrap}
.ms-plugin-market .mp-author-step:after{content:"";height:1px;background:var(--ms-divider);margin:0 12px;flex:1;min-width:6px}
.ms-plugin-market .mp-author-step:last-child:after{display:none}
.ms-plugin-market .mp-step-number{border:1px solid var(--ms-border);width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-size:12px;flex-shrink:0}
.ms-plugin-market .mp-author-step.is-active{font-weight:600;color:var(--ms-ink)}
.ms-plugin-market .mp-author-step.is-active .mp-step-number{background:var(--ms-brand);color:var(--ms-on-brand);border-color:var(--ms-brand)}
.ms-plugin-market .mp-author-step.is-done .mp-step-number{color:var(--ms-brand);border-color:var(--ms-brand)}
.ms-plugin-market.mp-author-drawer>.mp-frame>.mp-body,.ms-plugin-market.mp-submission-drawer>.mp-frame>.mp-body{padding:24px 28px 32px;overscroll-behavior:contain}
.ms-plugin-market.mp-author-drawer>.mp-frame>footer,.ms-plugin-market.mp-submission-drawer>.mp-frame>footer{justify-content:space-between;padding:16px 28px}
.ms-plugin-market .mp-author-footer-actions{display:flex;align-items:center;gap:10px}
.ms-plugin-market .mp-footer-help{max-width:210px;line-height:1.5}
.ms-plugin-market .mp-field{display:flex;flex-direction:column;align-items:stretch;gap:6px;min-width:0;width:100%;margin:0 0 18px;font-size:13px;font-weight:500}
.ms-plugin-market .mp-field input:not([type=checkbox]):not([type=radio]),.ms-plugin-market .mp-field textarea{width:100%;min-width:0;font-weight:400}
.ms-plugin-market .mp-field textarea{min-height:106px;resize:vertical}
.ms-plugin-market .mp-field small{font-weight:400;line-height:1.5}
.ms-plugin-market .mp-required:after{content:" *";color:var(--ms-error)}
.ms-plugin-market .mp-target-list{display:flex;flex-direction:column;gap:9px;margin-bottom:16px}
.ms-plugin-market .mp-target-option{display:flex;align-items:flex-start;gap:12px;padding:14px;border:1px solid var(--ms-border);border-radius:12px;cursor:pointer;background:var(--ms-surface);min-width:0}
.ms-plugin-market .mp-target-option>div,.ms-plugin-market .mp-component-option>div{min-width:0;flex:1}
.ms-plugin-market .mp-target-option p,.ms-plugin-market .mp-component-option p{margin:3px 0;font-size:12px;color:var(--ms-muted)}
.ms-plugin-market .mp-target-option.is-selected,.ms-plugin-market .mp-component-option.is-selected{border-color:var(--ms-brand);background:var(--ms-info-bg)}
.ms-plugin-market .mp-target-new{border-style:dashed}
.ms-plugin-market .mp-target-option input[type=radio],.ms-plugin-market .mp-component-option input[type=checkbox],.ms-plugin-market .mp-check-row input[type=checkbox]{accent-color:var(--ms-brand);width:17px;height:17px;min-height:0;flex:none;margin:4px 0 0;padding:0}
.ms-plugin-market .mp-identity-fields{display:grid;gap:16px;margin-top:18px}
.ms-plugin-market .mp-identity-fields .mp-field{margin:0}
.ms-plugin-market .mp-mode-choice{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:18px 0 22px}
.ms-plugin-market .mp-mode-option{display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;text-align:left;padding:14px;border-radius:11px;gap:4px}
.ms-plugin-market .mp-mode-option.is-selected{border-color:var(--ms-brand);box-shadow:inset 0 0 0 1px var(--ms-brand);background:var(--ms-info-bg)}
.ms-plugin-market .mp-mode-option small{font-weight:400;white-space:normal}
.ms-plugin-market .mp-version-fields{margin-top:20px;gap:18px}
.ms-plugin-market .mp-version-fields .mp-field{margin:0}
.ms-plugin-market .mp-compose-layout{display:grid;grid-template-columns:minmax(0,1fr) 216px;gap:18px;align-items:start}
.ms-plugin-market .mp-source-list{min-width:0}
.ms-plugin-market .mp-source-list>.mp-field{margin:0 0 12px}
.ms-plugin-market .mp-source{margin:0 0 10px}
.ms-plugin-market .mp-source-group{margin-bottom:16px;padding-bottom:8px;border-bottom:1px solid var(--ms-divider);min-width:0}
.ms-plugin-market .mp-source-location{margin:4px 0 8px;font-size:11px}
.ms-plugin-market .mp-select-all{display:flex;align-items:flex-start;gap:9px;font-size:12px;color:var(--ms-muted);padding:6px 0 10px;cursor:pointer}
.ms-plugin-market .mp-component-option{display:flex;align-items:flex-start;gap:11px;padding:14px 12px;border:1px solid var(--ms-border);border-radius:11px;margin-bottom:9px;cursor:pointer;min-width:0}
.ms-plugin-market .mp-component-option strong{font-size:13px}
.ms-plugin-market .mp-component-option .mp-mono{font-size:11px}
.ms-plugin-market .mp-component-option .mp-version-changed{color:var(--ms-warning)}
.ms-plugin-market .mp-missing-source{padding:14px;border:1px solid var(--ms-error);border-radius:11px;background:var(--ms-error-bg);margin-bottom:10px}
.ms-plugin-market .mp-selection-summary{padding:16px;border:1px solid var(--ms-border);border-radius:12px;background:var(--ms-paper);position:sticky;top:0;min-width:0}
.ms-plugin-market .mp-selection-count{font-size:26px;font-weight:600;color:var(--ms-brand);line-height:1.4}
.ms-plugin-market .mp-selection-summary p{font-size:12px;margin:5px 0}
.ms-plugin-market .mp-selection-summary ul{padding-left:18px;font-size:12px;margin:12px 0 0}
.ms-plugin-market .mp-selection-summary li{margin:9px 0;overflow-wrap:anywhere}
.ms-plugin-market .mp-selection-summary li strong{font-weight:500}
.ms-plugin-market .mp-selection-summary li small{display:block}
.ms-plugin-market .mp-selection-summary .mp-summary-version{margin-top:24px}
.ms-plugin-market .mp-disclosure{border:1px solid var(--ms-border);border-radius:10px;padding:12px 14px;margin:12px 0}
.ms-plugin-market .mp-disclosure>summary{cursor:pointer;font-size:13px;font-weight:500}
.ms-plugin-market .mp-disclosure .mp-limits{margin-top:12px}
.ms-plugin-market .mp-author-facts{border:1px solid var(--ms-border);border-radius:12px;overflow:hidden;margin:18px 0 22px}
.ms-plugin-market .mp-author-facts>div{padding:11px 14px;display:grid;grid-template-columns:100px minmax(0,1fr);gap:16px;border-bottom:1px solid var(--ms-divider);font-size:13px}
.ms-plugin-market .mp-author-facts>div:last-child{border-bottom:0}
.ms-plugin-market .mp-author-facts dt{color:var(--ms-muted)}.ms-plugin-market .mp-author-facts dd{margin:0;min-width:0}
.ms-plugin-market .mp-review-components,.ms-plugin-market .mp-check-results{display:flex;flex-direction:column;border:1px solid var(--ms-border);border-radius:12px;overflow:hidden;margin:12px 0 18px}
.ms-plugin-market .mp-review-component,.ms-plugin-market .mp-check-result{padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid var(--ms-divider);font-size:13px;min-width:0}
.ms-plugin-market .mp-review-component:last-child,.ms-plugin-market .mp-check-result:last-child{border-bottom:0}
.ms-plugin-market .mp-review-component>div,.ms-plugin-market .mp-check-result>div{flex:1;min-width:0}
.ms-plugin-market .mp-review-component p,.ms-plugin-market .mp-check-result p{font-size:11px;margin:3px 0 0;color:var(--ms-muted)}
.ms-plugin-market .mp-change-removed{background:var(--ms-warning-bg)}
.ms-plugin-market .mp-bundle-contents,.ms-plugin-market .mp-bundle-changes,.ms-plugin-market .mp-author-checks{margin:24px 0}
.ms-plugin-market .mp-body .mp-bundle-contents h3,.ms-plugin-market .mp-body .mp-author-checks h3,.ms-plugin-market .mp-author-preparation .mp-section-heading h3,.ms-plugin-market .mp-author-review .mp-section-heading h3{margin:0}
.ms-plugin-market .mp-body .mp-bundle-changes h3{margin-bottom:12px}
.ms-plugin-market .mp-author-checks{padding:16px;border:1px solid var(--ms-border);border-radius:12px;background:var(--ms-paper)}
.ms-plugin-market .mp-author-checks .mp-section-heading{margin:0 0 12px}
.ms-plugin-market .mp-inspection-notes{margin-top:12px;overflow-wrap:anywhere}
.ms-plugin-market .mp-inspection-notes p{margin:8px 0 0;font-size:13px;line-height:1.6}
.ms-plugin-market .mp-inspection-notes code{display:block;font-size:12px;color:var(--ms-muted)}
.ms-plugin-market .mp-author-checks h4{margin:14px 0 8px;font-size:12px;color:var(--ms-muted);font-weight:500}
.ms-plugin-market .mp-author-checks>.mp-check-result{border:1px solid var(--ms-border);border-radius:10px;background:var(--ms-surface)}
.ms-plugin-market .mp-check-results{background:var(--ms-surface);margin:8px 0}
.ms-plugin-market .mp-issues{display:grid;gap:14px}
.ms-plugin-market .mp-issues:empty{display:none}
.ms-plugin-market .mp-issues .mp-diagnostic{margin-top:12px}
.ms-plugin-market .mp-frozen-dependency{padding:12px 0;border-bottom:1px solid var(--ms-divider)}
.ms-plugin-market .mp-frozen-dependency:last-of-type{border-bottom:0}
.ms-plugin-market .mp-error-text{color:var(--ms-error)}
.ms-plugin-market .mp-submission-status{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
.ms-plugin-market .mp-submission-success{display:flex;align-items:center;gap:12px;padding:14px 16px;background:var(--ms-info-bg);border:1px solid var(--ms-border);border-radius:12px;margin-bottom:20px}
.ms-plugin-market .mp-submission-success>span{color:var(--ms-success);font-size:24px}
.ms-plugin-market .mp-submission-note{margin-top:24px}
@media(max-width:1100px){.ms-plugin-market .mp-history-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.ms-plugin-market.mp-guide>button{width:100%;justify-content:flex-start;gap:14px;text-align:start;padding:14px 20px;border-radius:var(--dsl-guide-entry-radius,16px);font-weight:400;line-height:1.4}
.ms-plugin-market.mp-guide>button>svg{flex:none;color:var(--ms-success)}
.ms-plugin-market.mp-guide>button>span{display:flex;flex-direction:column;min-width:0;gap:3px}
.ms-plugin-market.mp-guide small{font-size:11px;color:var(--ms-placeholder,var(--ms-muted))}
${submissionStyles}
@container (max-width:700px){${compactAuthor}}
@media(max-width:700px){${compactAuthor}
}
@media(prefers-reduced-motion:reduce){.ms-plugin-market *{scroll-behavior:auto!important}}
.ms-plugin-market .mp-record-table{overflow:auto;border:1px solid var(--ms-border);border-radius:14px;background:var(--ms-surface)}
.ms-plugin-market .mp-record-table table{border-collapse:collapse;width:100%;text-align:left;font-size:13px}
.ms-plugin-market .mp-record-table th,.ms-plugin-market .mp-record-table td{padding:15px 18px;border-bottom:1px solid var(--ms-divider);vertical-align:middle}
.ms-plugin-market .mp-record-table th{font-weight:500;color:var(--ms-muted);background:var(--ms-paper);white-space:nowrap}
.ms-plugin-market .mp-record-table tbody tr:last-child td{border-bottom:0}
.ms-plugin-market .mp-record-table td:last-child,.ms-plugin-market .mp-record-table th:last-child{position:sticky;right:0;background:var(--ms-surface);min-width:110px;white-space:nowrap}
.ms-plugin-market .mp-record-table th:last-child{background:var(--ms-paper)}
.ms-plugin-market .mp-record-table .mp-record-summary{min-width:200px}
.ms-plugin-market .mp-record-table .mp-record-summary p{font-size:11px;margin:4px 0 0;color:var(--ms-muted)}
.ms-plugin-market .mp-record-date{white-space:nowrap;font-size:12px}
.ms-plugin-market .mp-cell-note{display:block;margin-top:3px;font-size:12px;color:var(--ms-muted)}
.ms-plugin-market .mp-submission-frozen-note{padding:12px 14px;border:1px solid var(--ms-border);border-radius:10px;background:var(--ms-info-bg);margin-top:18px}

.ms-plugin-market .mp-source-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}
.ms-plugin-market .mp-source-tabs button.is-selected{border-color:var(--ms-brand);background:var(--ms-info-bg);font-weight:600}
.ms-plugin-market .mp-directory-summary{display:flex;gap:16px;align-items:center;justify-content:space-between;padding:16px;border:1px solid var(--ms-border);background:var(--ms-paper);border-radius:12px;margin-bottom:16px}
.ms-plugin-market .mp-directory-summary>div{min-width:0}.ms-plugin-market .mp-directory-summary p{overflow-wrap:anywhere;margin:5px 0 0}.ms-plugin-market .mp-directory-summary>button{flex:none}
.ms-plugin-market .mp-source-git-summary{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px}
.ms-plugin-market .mp-source-code-badges{display:inline-flex;flex-wrap:wrap;gap:6px}
.ms-plugin-market .mp-source-code{display:grid;gap:14px;min-width:0;margin:24px 0}
.ms-plugin-market .mp-source-code>.mp-section-heading{margin-bottom:0;align-items:flex-start}
.ms-plugin-market .mp-source-code-card{border:1px solid var(--ms-border);background:var(--ms-paper);border-radius:12px;padding:18px;min-width:0}
.ms-plugin-market .mp-source-code-heading{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:16px;overflow-wrap:anywhere}
.ms-plugin-market .mp-source-code-facts{display:grid;grid-template-columns:90px minmax(0,1fr);gap:10px 16px;margin:0;font-size:13px;line-height:1.6}
.ms-plugin-market .mp-source-code-facts dt{color:var(--ms-muted)}.ms-plugin-market .mp-source-code-facts dd{margin:0;overflow-wrap:anywhere;min-width:0}
.ms-plugin-market .mp-source-code-note{font-size:12px;color:var(--ms-muted);line-height:1.6;margin:12px 0 0}
.ms-plugin-market .mp-directory-location{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--ms-divider)}
.ms-plugin-market .mp-directory-location code{overflow-wrap:anywhere;min-width:0}.ms-plugin-market .mp-directory-entries{display:grid;gap:4px}
.ms-plugin-market .mp-directory-entry{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--ms-divider)}
.ms-plugin-market .mp-directory-entry>span{overflow-wrap:anywhere;min-width:0}
@media(max-width:600px){.ms-plugin-market .mp-directory-summary{flex-wrap:wrap}.ms-plugin-market .mp-source-code-card{padding:14px}.ms-plugin-market .mp-source-code-facts{grid-template-columns:74px minmax(0,1fr);gap:8px}.ms-plugin-market .mp-source-code>.mp-section-heading{flex-wrap:wrap}}
`;
