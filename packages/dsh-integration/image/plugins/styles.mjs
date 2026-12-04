/** Scoped enterprise surfaces inherit the native renderer theme in both light and dark mode. */
export const marketStyles = `
.ms-plugin-market { color:var(--ms-ink,var(--dsw-alias-label-primary)); font:14px/1.55 var(--ms-font,system-ui); min-width:0; overflow-wrap:anywhere; }
.ms-plugin-market * { box-sizing:border-box; }
.ms-plugin-market h2,.ms-plugin-market h3,.ms-plugin-market p { margin:0; }
.ms-plugin-market h2 { font-size:20px; }
.ms-plugin-market h3 { font-size:16px; }
.ms-plugin-market p { margin-block:8px; white-space:pre-line; }
.ms-plugin-market button { font:inherit; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); color:inherit; border-radius:7px; padding:5px 11px; cursor:pointer; }
.ms-plugin-market button:disabled { opacity:.6; cursor:default; }
.ms-plugin-market .mp-primary { background:var(--ms-brand,var(--dsw-alias-brand-primary)); color:var(--ms-on-brand,var(--dsw-alias-label-on-color)); }
.ms-plugin-market :focus-visible { outline:2px solid var(--ms-brand,var(--dsw-focus-ring-color)); outline-offset:2px; }
.ms-plugin-market .mp-tools,.ms-plugin-market .mp-foot,.ms-plugin-market .mp-heading,.ms-plugin-market .mp-record,.ms-plugin-market.mp-installed { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
.ms-plugin-market .mp-tools>label,.ms-plugin-market .mp-tools>h3,.ms-plugin-market .mp-foot>span { margin-inline-end:auto; }
.ms-plugin-market .mp-tools { margin-block:12px 20px; }
.ms-plugin-market .mp-tools label { display:flex; align-items:center; gap:6px; border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:8px; padding:5px 10px; max-width:100%; }
.ms-plugin-market input { font:inherit; color:inherit; background:transparent; max-width:100%; width:15ch; border:none; }
.ms-plugin-market .mp-tools span,.ms-plugin-market small,.ms-plugin-market .mp-package { color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-package { font-size:12px; }
.ms-plugin-market .mp-cards { display:grid; gap:14px; grid-template-columns:repeat(auto-fill,minmax(min(100%,360px),1fr)); }
.ms-plugin-market .mp-card,.ms-plugin-market .mp-record,.ms-plugin-market .mp-history article { background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); border-radius:12px; padding:16px; }
.ms-plugin-market .mp-record,.ms-plugin-market .mp-history article { margin-block:10px; }
.ms-plugin-market .mp-foot { margin-block-start:14px; padding-block-start:12px; border-block-start:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market .mp-icon { display:grid; place-items:center; padding:8px; background:var(--ms-subtle,var(--dsw-alias-bg-layer-3)); color:var(--ms-brand,var(--dsw-alias-brand-primary)); border-radius:9px; }
.ms-plugin-market .mp-feedback { padding:18px; display:flex; align-items:center; gap:12px; }
.ms-plugin-market.mp-dialog { position:fixed; box-sizing:border-box; color:var(--ms-ink,var(--dsw-alias-label-primary)); background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); padding:0; }
.ms-plugin-market.mp-dialog::backdrop { background:color-mix(in srgb,var(--ms-ink,var(--dsw-alias-label-primary)) 35%,transparent); }
.ms-plugin-market.mp-drawer { inset:0 0 0 auto; margin:0; width:min(540px,100vw); max-width:100vw; height:100dvh; max-height:100dvh; }
.ms-plugin-market.mp-confirm { inset:0; margin:auto; border-radius:14px; width:min(440px,calc(100vw - 24px)); max-height:90dvh; }
.ms-plugin-market .mp-frame { display:flex; flex-direction:column; max-height:inherit; height:100%; }
.ms-plugin-market .mp-body { min-height:0; overflow-y:auto; padding:18px 22px; }
.ms-plugin-market header,.ms-plugin-market footer { display:flex; justify-content:space-between; align-items:center; gap:10px; padding:14px 20px; border-bottom:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market footer { justify-content:flex-end; border:0; border-top:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-plugin-market .mp-drawer .mp-body,.ms-plugin-market.mp-drawer>.mp-frame>.mp-body { flex:1; }
.ms-plugin-market .mp-install-facts { display:grid; grid-template-columns:auto minmax(0,1fr); gap:8px 12px; margin:14px 0; }
.ms-plugin-market .mp-install-facts dt { color:var(--ms-muted,var(--dsw-alias-label-secondary)); }
.ms-plugin-market .mp-install-facts dd { margin:0; }
.ms-plugin-market .mp-history article>span { margin-inline-start:8px; }
.ms-plugin-market .mp-history button[aria-pressed=true] { color:var(--ms-brand,var(--dsw-alias-brand-primary)); border-color:currentColor; }
.ms-plugin-market .mp-author { margin-block:12px 22px; }
.ms-plugin-market .mp-author>.mp-card { margin-block-start:10px; }
.ms-plugin-market .mp-author .mp-tools { justify-content:space-between; margin-block:0; }
.ms-plugin-market .mp-author-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
.ms-plugin-market .mp-author-grid label { display:grid; gap:5px; min-width:0; }
.ms-plugin-market .mp-wide { grid-column:1/-1; }
.ms-plugin-market .mp-author-grid input,.ms-plugin-market .mp-author-grid textarea { font:inherit; color:inherit; background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); border-radius:6px; padding:7px 9px; width:100%; }
.ms-plugin-market .mp-author-grid textarea { min-height:75px; resize:vertical; }
.ms-plugin-market .mp-author .mp-foot,.ms-plugin-market .mp-files li { justify-content:space-between; }
.ms-plugin-market .mp-files { padding:0; list-style:none; }
.ms-plugin-market .mp-files li,.ms-plugin-market .mp-projects { display:flex; flex-wrap:wrap; gap:8px; margin-block:6px; }
.ms-plugin-market .mp-hash { font-family:monospace; }

`;
