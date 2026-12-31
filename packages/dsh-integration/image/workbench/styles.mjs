export const styles = `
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
.ms-dsh-restart-dialog:has(.ms-dsh-restart-plugins) { width: min(440px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; }
.ms-dsh-restart-dialog:has(.ms-dsh-restart-plugins) > strong { font-size: 17px; }
.ms-dsh-restart-plugins { list-style: none; margin: 14px 0; padding: 0 14px; max-height: min(32dvh, 260px); overflow: auto; background: var(--ms-subtle); border-radius: 8px; }
.ms-dsh-restart-plugins li { padding: 12px 0; overflow-wrap: anywhere; }
.ms-dsh-restart-plugins li + li { border-top: 1px solid var(--ms-divider); }
.ms-dsh-restart-plugins li > div:first-child { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 2px 10px; }
.ms-dsh-restart-plugins li span { color: var(--ms-brand); font-variant-numeric: tabular-nums; font-weight: 600; }
.ms-dsh-restart-plugins li > div + div { color: var(--ms-muted); font-size: 13px; margin-top: 3px; }
.ms-dsh-restart-dialog:has(.ms-dsh-restart-plugins) .ms-dsh-restart-actions { flex-wrap: wrap; }
.ms-dsh-restart-dialog:has(.ms-dsh-restart-plugins) button { min-height: 40px; }
.ms-dsh-restart-progress { height: 4px; margin-top: 16px; border-radius: 4px; background: repeating-linear-gradient(100deg, var(--ms-brand) 0 10px, var(--ms-subtle) 10px 20px); }
.ms-dsh-restart-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.ms-dsh-restart-actions button { padding: 6px 12px; border: 1px solid var(--ms-border); border-radius: 8px; background: var(--ms-surface); color: var(--ms-ink); cursor: pointer; }
.ms-dsh-restart-actions button:nth-child(2) { background: var(--ms-brand); color: var(--ms-on-brand); }
.ms-dsh-recovery-status { display: block; padding: 4px 8px; color: var(--ms-muted-on-forest); font-size: 12px; overflow-wrap: anywhere; }
`;
