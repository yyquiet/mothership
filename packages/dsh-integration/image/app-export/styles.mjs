export const exportStyles = `
.ms-plugin-market.ms-export { display:grid; gap:20px; grid-template-columns:minmax(0,1fr); max-width:960px; }
.ms-export .me-panel { display:grid; gap:16px; grid-template-columns:minmax(0,1fr); padding:clamp(14px,3vw,24px); border:1px solid var(--ms-border,var(--dsw-alias-border-l3)); background:var(--ms-surface,var(--dsw-alias-bg-layer-1)); border-radius:14px; }
.ms-export .me-fields { display:grid; gap:14px; grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr)); }
.ms-export .mp-field { margin:0; }
.ms-export .me-line,.ms-export .me-item { display:flex; align-items:center; flex-wrap:wrap; gap:10px; justify-content:space-between; }
.ms-export .me-item { padding-block:12px; border-bottom:1px solid var(--ms-divider,var(--dsw-alias-border-l1)); }
.ms-export .me-info { min-width:0; flex:1 1 180px; }
.ms-export .mp-check-row { display:flex; align-items:flex-start; gap:10px; cursor:pointer; }
.ms-export .me-reason { display:block; margin-top:4px; line-height:1.5; }
.ms-export .mp-check-row:has(input:disabled) { cursor:default; }
.ms-export .me-item:last-child { border-bottom:none; }
.ms-export .me-fields .mp-field,.ms-export .mp-hash { overflow-wrap:anywhere; min-width:0; }
.ms-export .mp-hash { display:block; font-size:12px; }
.ms-export .me-footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:10px; }
.ms-export .me-download { color:var(--ms-brand,var(--dsw-alias-brand-primary)); font-weight:500; }
.ms-export .mp-diagnostic { margin:0; }
`;
