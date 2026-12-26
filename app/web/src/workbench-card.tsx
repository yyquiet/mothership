import { currentLanguage, MessageError, translate, useT } from "@mothership/ui/i18n";
import { beginWorkbenchLaunch, linkWorkbench, type WorkbenchLaunch } from "./workbench-language";
import { ThemeEmblem } from "@mothership/ui";
import type { ReactNode } from "react";
import "./workbench.css";

/** Reserve a tab during the click, before startup or connect consumes browser user activation. */
export function openWorkbenchTab() {
  const tab = window.open("about:blank", "_blank");
  if (!tab) return null;
  tab.opener = null;
  tab.document.title = translate("console.openingDshWorkspace");
  tab.document.body.textContent = translate("console.connectingToDshWorkspace");
  return beginWorkbenchLaunch(tab);
}

export type WorkbenchHandoff = { url: string; ticket: string };

/** Navigate the reserved tab (or reconnect in place) without putting credentials in the URL. */
export function submitHandoff({ url, ticket }: WorkbenchHandoff, launch?: WorkbenchLaunch) {
  const target = new URL(url);
  if (target.pathname !== "/_handoff" || !["http:", "https:"].includes(target.protocol) ||
      target.username || target.password || target.hash || !/^[\w-]{32}$/.test(ticket) ||
      [...target.searchParams.keys()].some(key => key !== "returnTo"))
    throw new MessageError("console.workspaceNoLongerAccessibleReturnTo");
  target.searchParams.set("lang", currentLanguage() === "en-US" ? "en" : "zh");
  const doc = (launch?.tab ?? window).document;
  // HTTPS to loopback HTTP otherwise produces Origin: null. Send only the console origin.
  const referrer = doc.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "origin";
  if (location.protocol === "https:" && target.protocol === "http:" && target.hostname.endsWith(".localhost"))
    doc.head.append(referrer);
  const form = doc.createElement("form");
  form.method = "post";
  form.action = target.href;
  const input = doc.createElement("input");
  input.type = "hidden";
  input.name = "ticket";
  input.value = ticket;
  form.append(input);
  doc.body.append(form);
  try {
    if (launch) linkWorkbench(launch, target.origin);
    form.submit();
  } finally {
    form.remove();
    referrer.remove();
  }
}

export type WorkbenchCardStatus = { label: string; tone?: "success" | "warning" | "error" | "info"; detail: string };

/** Uses the same card layout for cloud and local workbenches, regardless of the actions they offer. */
export function WorkbenchCard({ source, name, status, subtitle, facts, actions, children }: {
  source: "cloud" | "local"; name: string; status: WorkbenchCardStatus; subtitle?: string;
  facts?: readonly { label: string; value: ReactNode }[]; actions?: ReactNode; children?: ReactNode;
}) {
  const t = useT();
  const cloud = source === "cloud";
  const icon = <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round">
    {cloud ? <path d="M6 17a4 4 0 0 1-.5-8A6 6 0 0 1 17 8a4.5 4.5 0 0 1 0 9Z"/>
      : <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M1.5 20h21"/></>}
  </svg>;
  return <article className="workbench-card" data-source={source} role="region" aria-label={name}>
    <span className="workbench-card-icon" aria-hidden="true">
      {cloud ? icon : <ThemeEmblem kind="workspace" fallback={icon}/>}
    </span>
    <h2 className="workbench-card-title">{name}</h2>
    <span className="workbench-card-status" data-tone={status.tone} role="status">{status.label}</span>
    {!cloud && <span className="workbench-card-source-label">{t("console.localComputer")}</span>}
    {subtitle && <p className="workbench-card-subtitle">{subtitle}</p>}
    {status.detail && <p className="workbench-card-detail">{status.detail}</p>}
    {!!facts?.length && <dl className="workbench-card-facts">
      {facts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {children && <div className="workbench-card-feedback">{children}</div>}
    {actions && <div className="workbench-card-actions">{actions}</div>}
  </article>;
}
