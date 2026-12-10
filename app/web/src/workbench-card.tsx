import type { ReactNode } from "react";

export type WorkbenchCardStatus = { label: string; tone?: "success" | "warning" | "error" | "info"; detail: string };

/** Uses the same card layout for cloud and local workbenches, regardless of the actions they offer. */
export function WorkbenchCard({ source, name, status, actions, children }: {
  source: "cloud" | "local"; name: string; status: WorkbenchCardStatus; actions?: ReactNode; children?: ReactNode;
}) {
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
        {cloud ? "云端" : "本地电脑"}
      </div>
      <span className="workbench-card-status" data-tone={status.tone}>{status.label}</span>
    </div>
    <h2 className="workbench-card-title">{name}</h2>
    <p className="workbench-card-detail">{status.detail}</p>
    {children && <div className="workbench-card-feedback">{children}</div>}
    {actions && <div className="workbench-card-actions">{actions}</div>}
  </article>;
}
