import { translate } from "@mothership/ui/i18n";
import type { AppExportSummary } from "@mothership/plugins/contracts";

export type ExportTarget = { source: "cloud" | "local"; organizationId: string; workspaceId: string };

/** 目标始终为稳定工作台，运行实例变化不会改变下载链接。 */
export function exportUrl({ source, organizationId, workspaceId }: ExportTarget, id?: string) {
  return (
    "/api/app-exports" +
    (id ? "/" + encodeURIComponent(id) + "/download" : "") +
    "?" +
    new URLSearchParams({ organizationId, workspaceId, source })
  );
}

type Status = Pick<AppExportSummary, "status" | "expiresAt">;

export function canDownload(job: Status, now: number) {
  return job.status === "ready" && !!job.expiresAt && Date.parse(job.expiresAt) > now;
}

export function retryHint(job: Status) {
  return job.status === "failed" || job.status === "cancelled" ? translate("console.exportRetryHint") : null;
}

export function exportStatus(job: Status, now: number) {
  switch (job.status) {
    case "building":
      return translate("console.exportBuilding");
    case "uploading":
      return translate("console.exportUploading");
    case "verifying":
      return translate("console.exportVerifying");
    case "failed":
      return translate("console.exportFailed");
    case "cancelled":
      return translate("console.exportCancelled");
    case "ready": {
      if (!canDownload(job, now)) return translate("common.expired");
      const minutes = Math.ceil((Date.parse(job.expiresAt!) - now) / 60_000);
      return translate("console.exportTimeLeft", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    }
    default:
      return translate("common.expired");
  }
}
