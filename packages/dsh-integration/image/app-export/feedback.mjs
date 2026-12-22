import { createElement as h } from "react";
import { msg } from "../locale.mjs";
import { failureDetails, failureText } from "../failure-view.mjs";
import { formatPluginSize } from "../plugins/format.mjs";
import { authorIssueDescription } from "../plugins/views/author-issues.mjs";
import { inspectionReasons, reasonKey, submissionReasons, pluginReason } from "../plugins/failures.mjs";

const reasons = {
  PERMISSION_DENIED: "exportDenied",
  INVALID_ORIGIN: "exportDenied",
  OPERATION_BUSY: "exportBusy",
  VALIDATION_FAILED: "exportValidation",
  APP_EXPORT_SOURCE_CHANGED: "exportChanged",
  APP_EXPORT_BUNDLE_LIMIT: "exportBundleLimit",
  APP_EXPORT_SIZE_LIMIT: "exportSizeLimit",
  APP_EXPORT_QUOTA_EXCEEDED: "exportQuota",
  APP_EXPORT_INTEGRITY_FAILED: "exportIntegrity",
  APP_EXPORT_EXPIRED: "exportExpired",
  APP_EXPORT_INTERRUPTED: "exportInterrupted",
};

export function ExportFailure({ error, limits }) {
  if (!error) return null;
  const code = error.code,
    normalized = pluginReason(code);
  let key =
    reasonKey(reasons, code) ?? reasonKey(inspectionReasons, normalized) ?? reasonKey(submissionReasons, normalized);
  const positive = (value) => (Number.isSafeInteger(value) && value > 0 ? value : undefined);
  const max = positive(error.params?.maxBytes);
  if (key === "exportQuota" && !max) key = "exportQuotaFallback";
  const issue = error.issue && normalized ? authorIssueDescription({ ...error.issue, code: normalized }) : null;
  const params = {
    limit: positive(error.params?.limit) ?? limits?.maxBundles ?? 50,
    size: formatPluginSize(max ?? limits?.maxBytes),
  };
  return h(
    "div",
    { role: "alert", className: "mp-diagnostic" },
    error.packageName && h("strong", null, error.packageName),
    h("p", null, issue?.reason ?? (key ? msg(key, params) : failureText(error, "exportUnknownFailure"))),
    issue?.location && h("code", null, issue.location),
    issue?.suggestions?.map((text) => h("p", { key: text }, text)),
    error.status !== 403 && failureDetails(error, key && code),
  );
}
