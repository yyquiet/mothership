import type { SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import type { BrowserApi, Permissions } from "@mothership/ui";
import type {
  PluginApprovalInput, PluginApprovalReply, PluginDefinition, PluginFilePreview, PluginRejectionInput, PluginRejectionReply, PluginSubmission, PluginSourceCode,
  PluginDirectPublishInput, PluginUploadPreview,
} from "../contracts";

/** Platform management resource and immutable release DTOs. */
export type PluginEntry = SystemResourceEntry<PluginDefinition>;
export type PluginVersion = SystemVersion<PluginDefinition>;

/** An availability change confirmed against one observed resource revision. */
export type PluginAvailabilityAction =
  | { type: "enable" | "disable" }
  | { type: "withdraw" | "restore"; version: PluginVersion };

/** Both responses are pinned together for the duration of one review. */
export type PluginReview = { submission: PluginSubmission; entry: PluginEntry | null; requestId?: string };

export function canReviewSubmission(submission: PluginSubmission, decision: "approve" | "reject") {
  return submission.status === "pending" && (decision === "reject" || !submission.dependencyFailure);
}

/** The exact frozen package allowed by the file API. */
export type PluginFileTarget = { submissionId: string } | { resourceId: string; versionId: string };

export const pluginPath = "/api/plugins";
export const submissionsPath = `${pluginPath}/submissions`;
const uploadsPath = `${pluginPath}/uploads`;

/** Direct publication is independent of submission review and grant management. */
export function canUploadPlugins(permissions: Permissions) {
  return ["plugin.read", "plugin.upload", "plugin.write", "plugin.publish"].every(key => permissions[key] === "all");
}

/** Finds the currently selected publication even if it has been withdrawn. */
export function currentPluginVersion(entry: PluginEntry) {
  return entry.versions.find(version => version.id === entry.currentVersionId);
}

function filePath(target: PluginFileTarget, path: string) {
  const owner = "submissionId" in target ? `${submissionsPath}/${target.submissionId}`
    : `${pluginPath}/${target.resourceId}/versions/${target.versionId}`;
  return `${owner}/file?path=${encodeURIComponent(path)}`;
}

/** Uses the caller's account binding and leaves HTTP status and code intact for retry/refresh. */
export function pluginAdminApi(api: BrowserApi) {
  const entry = (id: string, signal?: AbortSignal) => api<PluginEntry>(`${pluginPath}/${id}`, "GET", undefined, signal);
  return {
    entry,
    entries: (signal?: AbortSignal) => api<PluginEntry[]>(pluginPath, "GET", undefined, signal),
    upload(file: File) {
      const body = new FormData();
      body.append("file", file);
      return api<PluginUploadPreview>(uploadsPath, "POST", body);
    },
    publishUpload(id: string, input: PluginDirectPublishInput) {
      return api<PluginApprovalReply>(`${uploadsPath}/${id}/publish`, "POST", input);
    },
    submissions: (signal?: AbortSignal) => api<PluginSubmission[]>(submissionsPath, "GET", undefined, signal),
    async review(id: string, signal?: AbortSignal): Promise<PluginReview> {
      const { data: submission, requestId } = await api.receipt<PluginSubmission>(`${submissionsPath}/${id}`, "GET", undefined, signal);
      return { submission, requestId, entry: submission.resourceId ? await entry(submission.resourceId, signal) : null };
    },
    approve({ submission, entry }: PluginReview, operationId: string) {
      const input: PluginApprovalInput = {
        submissionId: submission.id, submissionRevision: submission.revision, resourceRevision: entry?.revision ?? null,
        artifactSha256: submission.definition.sha256, operationId,
      };
      return api<PluginApprovalReply>(`${submissionsPath}/${submission.id}/approve`, "POST", input);
    },
    reject(submission: PluginSubmission, reason: string, operationId: string) {
      const input: PluginRejectionInput = { submissionRevision: submission.revision, reason: reason.trim(), operationId };
      return api<PluginRejectionReply>(`${submissionsPath}/${submission.id}/reject`, "POST", input);
    },
    setForceInstall(entry: PluginEntry, forceInstall: boolean) {
      return api<PluginEntry>(`${pluginPath}/${entry.id}/force-install`, "PATCH", { forceInstall, revision: entry.revision });
    },
    changeAvailability(entry: PluginEntry, action: PluginAvailabilityAction) {
      const base = `${pluginPath}/${entry.id}`;
      const revision = entry.revision;
      if ("version" in action) {
        const version = `${base}/versions/${action.version.id}`;
        return action.type === "restore" ? api<PluginVersion>(`${version}/restore`, "POST", { revision })
          : api<PluginVersion>(version, "DELETE", { revision });
      }
      return api<PluginEntry>(`${base}/enabled`, "PATCH", { enabled: action.type === "enable", revision });
    },
    file: (target: PluginFileTarget, path: string, signal?: AbortSignal) => api<PluginFilePreview>(filePath(target, path), "GET", undefined, signal),
    download: (target: PluginFileTarget, path: string) => api.raw(`${filePath(target, path)}&download=1`),
    sourceCode: (resourceId: string, versionId: string, signal?: AbortSignal) =>
      api<PluginSourceCode[]>(`${pluginPath}/${resourceId}/versions/${versionId}/source-code`, "GET", undefined, signal),
  };
}
