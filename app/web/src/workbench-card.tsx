import { currentLanguage, translate, useT } from "@mothership/ui/i18n";
import { beginWorkbenchLaunch, linkWorkbench, type WorkbenchLaunch } from "./workbench-language";
import type { ReactNode } from "react";

/** Reserve a tab during the click, before startup or connect consumes browser user activation. */
export function openWorkbenchTab() {
  const tab = window.open("about:blank", "_blank");
  if (!tab) return null;
  tab.opener = null;
  tab.document.title = translate("console.openingDshWorkspace");
  tab.document.body.textContent = translate("console.connectingToDshWorkspace");
  return beginWorkbenchLaunch(tab);
}

/** The gateway landing page has no authenticated session until the one-time ticket is exchanged. */
export function localizedHandoff(url: string, launch?: WorkbenchLaunch) {
  const target = new URL(url, location.origin);
  if (target.pathname === "/_handoff" && ["http:", "https:"].includes(target.protocol)) {
    target.searchParams.set("lang", currentLanguage() === "en-US" ? "en" : "zh");
    if (launch) linkWorkbench(launch, target.origin);
  }
  return target.href;
}

export type WorkbenchCardStatus = { label: string; tone?: "success" | "warning" | "error" | "info"; detail: string };

/** Uses the same card layout for cloud and local workbenches, regardless of the actions they offer. */
export function WorkbenchCard({ source, name, status, actions, children }: {
  source: "cloud" | "local"; name: string; status: WorkbenchCardStatus; actions?: ReactNode; children?: ReactNode;
}) {
  const t = useT();
  const cloud = source === "cloud";
  return <article className="workbench-card" role="region" aria-label={name}>
    <div className="workbench-card-heading">
      <div className="workbench-card-source">
        <span className="workbench-card-icon" aria-hidden="true">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
            strokeLinecap="round" strokeLinejoin="round">
            {cloud ? <path d="M6 17a4 4 0 0 1-.5-8A6 6 0 0 1 17 8a4.5 4.5 0 0 1 0 9Z"/>
              : <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M1.5 20h21"/></>}
          </svg>
        </span>
        {cloud ? t("console.cloud") : t("console.localComputer")}
      </div>
      <span className="workbench-card-status" data-tone={status.tone}>{status.label}</span>
    </div>
    <h2 className="workbench-card-title">{name}</h2>
    <p className="workbench-card-detail">{status.detail}</p>
    {children && <div className="workbench-card-feedback">{children}</div>}
    {actions && <div className="workbench-card-actions">{actions}</div>}
  </article>;
}
