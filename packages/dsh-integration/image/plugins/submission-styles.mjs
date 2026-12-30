/** The native chat and sidebar resize independently of the viewport. */
export const submissionStyles = `
.mp-submission-seat { box-sizing:border-box; width:100%; height:100%; min-height:0; min-width:0; padding:16px; container:mp-seat / inline-size }
.mp-submission-content,.mp-submission-content>.mp-author { height:100%; min-height:0; min-width:0 }
.mp-submission-content[hidden] { display:none }
.ms-plugin-market.mp-draft-recovery { display:grid; gap:14px; align-content:start; overflow:auto; max-height:100%; overflow-wrap:anywhere }
.mp-submission-content>.mp-author { container-type:inline-size }
.ms-plugin-market.mp-dialog.mp-inline { position:relative; display:block; width:100%; height:100%; max-height:none; max-width:none; margin:0; border:1px solid var(--ms-border); border-radius:15px }
.ms-plugin-market.mp-inline .mp-body { min-height:0 }
.ms-plugin-market.mp-slip-list { display:grid; gap:10px; margin-block:20px 8px; container:mp-chat / inline-size }
.ms-plugin-market.mp-slip-pane { height:100%; overflow:auto; overscroll-behavior:contain }
.ms-plugin-market .mp-slip-card,.ms-plugin-market button.mp-slip-quick { background:var(--ms-surface); border:1px solid var(--ms-border); border-radius:15px }
.ms-plugin-market button.mp-slip-quick { width:100%; text-align:start; padding:16px; gap:13px; line-height:1.4; justify-content:flex-start; color:var(--ms-ink) }
.ms-plugin-market button.mp-slip-quick:hover { background:color-mix(in srgb,var(--ms-subtle) 50%,var(--ms-surface)); border-color:color-mix(in srgb,var(--ms-brand) 50%,var(--ms-border)) }
.mp-slip-quick>svg { color:var(--ms-muted); flex:none }
.mp-slip-identity,.mp-slip-name,.mp-slip-stamp,.mp-slip-top,.mp-slip-number,.mp-slip-card>footer { display:flex; align-items:center }
.mp-slip-identity { min-width:0; gap:13px }
.mp-slip-icon,.mp-slip-ok { display:grid; place-items:center; flex:none }
.mp-slip-icon { width:43px; height:43px; border:1px solid color-mix(in srgb,var(--ms-success) 19%,transparent); background:var(--ms-info-bg); color:var(--ms-brand); border-radius:12px }
.mp-slip-text { min-width:0; overflow-wrap:anywhere }
.mp-slip-name { font-size:16px; font-weight:600; flex-wrap:wrap; gap:8px; line-height:1.45 }
.mp-slip-version { font-size:12px; font-weight:500; font-variant-numeric:tabular-nums; padding:1px 7px; border-radius:6px; background:var(--ms-subtle); color:var(--ms-muted) }
.mp-slip-stamp { gap:5px; color:var(--ms-success); margin-top:5px; font-size:13px; flex-wrap:wrap }
.mp-slip-stamp time { color:var(--ms-muted); font-weight:400; font-variant-numeric:tabular-nums; white-space:pre }
.ms-plugin-market .mp-slip-status.mp-tag { margin-inline-start:auto; gap:5px; font-size:13px; font-weight:500; border-radius:7px; padding:5px 9px; line-height:1.4; flex:none }
.mp-slip-card { --mp-inset:26px; width:100%; max-width:760px; margin-inline:auto; overflow:hidden }
.mp-slip-top { padding:21px var(--mp-inset); gap:12px; border-bottom:1px solid var(--ms-border); background:linear-gradient(100deg,color-mix(in srgb,var(--ms-info-bg) 74%,var(--ms-surface)),var(--ms-surface) 85%) }
.ms-plugin-market .mp-slip-top h2 { font-size:19px; line-height:1.4 }
.mp-slip-ok { border-radius:50%; width:32px; height:32px; color:var(--ms-on-brand); background:var(--ms-brand) }
.mp-slip-ok svg { stroke-width:2.4 }
.mp-slip-detail { padding:24px var(--mp-inset) }
.mp-slip-detail .mp-slip-icon { width:49px; height:49px; border-radius:13px }
.mp-slip-detail .mp-slip-name { font-size:19px }
.mp-slip-package { display:block; font-size:13px; color:var(--ms-muted); margin-top:3px }
.mp-slip-facts { display:grid; grid-template-columns:max-content minmax(0,1fr); align-items:center; gap:12px 25px; margin:23px 0 0; padding-top:20px; border-top:1px solid var(--ms-divider) }
.mp-slip-facts dt { color:var(--ms-muted) }
.mp-slip-facts dd { margin:0; font-variant-numeric:tabular-nums }
.mp-slip-number { flex-wrap:wrap; gap:6px }
.mp-slip-number .mp-mono { font-size:13px; user-select:all; min-width:0; max-width:calc(100% - 34px) }
.ms-plugin-market .mp-slip-number button { min-height:28px; padding:5px; border:0; color:var(--ms-muted) }
.mp-slip-notes { margin-top:21px; padding:16px 18px; border-radius:10px; background:var(--ms-field) }
.ms-plugin-market .mp-slip-notes h3 { font-size:14px; font-weight:600 }
.ms-plugin-market .mp-slip-notes p { margin:6px 0 0; line-height:1.8; color:color-mix(in srgb,var(--ms-ink) 42%,var(--ms-muted)); white-space:pre-wrap }
.mp-slip-card>footer { justify-content:space-between; gap:16px; border-top:1px solid var(--ms-divider); padding:16px var(--mp-inset); font-size:13px; color:var(--ms-muted) }
.ms-plugin-market .mp-slip-card>footer button { font-size:14px; color:var(--ms-ink); flex:none; padding-inline:20px }
@container mp-seat (min-width:526px) {
 .ms-plugin-market.mp-inline .mp-author-step { flex:1 1 auto }
 .ms-plugin-market.mp-inline .mp-author-step:last-child { flex:0 0 auto }
}
@container mp-chat (max-width:420px) {
 .ms-plugin-market button.mp-slip-quick { gap:8px; padding:12px }
 .mp-slip-quick .mp-slip-identity { gap:9px }
 .mp-slip-quick .mp-slip-icon { width:35px; height:35px }
 .mp-slip-quick .mp-slip-name { font-size:15px; gap:5px }
 .ms-plugin-market .mp-slip-quick .mp-slip-status { font-size:12px; padding:4px 7px }
}
@container mp-chat (max-width:345px) {
 .mp-slip-quick .mp-slip-icon,.mp-slip-quick .mp-slip-status svg { display:none }
}
@container mp-chat (max-width:300px) {
 .ms-plugin-market button.mp-slip-quick { display:grid; grid-template-columns:minmax(0,1fr) auto }
 .ms-plugin-market .mp-slip-quick .mp-slip-status { margin:0; grid-row:2; justify-self:start }
 .mp-slip-quick>svg { grid-column:2; grid-row:1 / 3 }
}
@container mp-seat (max-width:525px) {
 .ms-plugin-market.mp-inline .mp-author-step { position:relative; flex-direction:column; text-align:center; white-space:normal; text-wrap:balance; line-height:1.4; padding-inline:2px }
 .ms-plugin-market.mp-inline .mp-author-step:after { position:absolute; top:11px; inset-inline-start:calc(50% + 20px); width:calc(100% - 40px); margin:0 }
 .mp-slip-card { --mp-inset:17px }
 .mp-slip-top { padding-block:17px; flex-wrap:wrap; gap:9px }
 .mp-slip-detail { padding-block:17px }
 .mp-slip-facts { grid-template-columns:minmax(0,1fr); gap:5px }
 .mp-slip-facts dt:not(:first-child) { margin-top:6px }
 .mp-slip-number { justify-content:space-between }
 .mp-slip-number .mp-mono { font-size:12px; letter-spacing:-.2px }
 .mp-slip-notes { padding:13px; margin-top:14px }
 .mp-slip-card>footer { font-size:12px; padding-block:13px; gap:8px }
 .ms-plugin-market .mp-slip-card>footer button { margin-inline-start:auto; padding-inline:12px }
}
`;
