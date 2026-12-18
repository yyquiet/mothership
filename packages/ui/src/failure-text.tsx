import { ApiError } from "@mothership/api/client";
import { wireCodePattern } from "@mothership/api/contracts";
import { errorMessage, failureMessage, useT, type PublicFailure } from "./i18n";

/** Render only projected fields. This component never enumerates diagnostics or the raw exception. */
export function FailureText({ failure, summary }: { failure: PublicFailure | Error; summary?: string }) {
  const t = useT();
  if (failure instanceof Error && !(failure instanceof ApiError)) return <>{summary ?? errorMessage(failure)}</>;
  const message = failure.status === 500 ? failureMessage(failure) : summary ?? failureMessage(failure);
  const code = failure.status === 500 ? "INTERNAL_ERROR"
    : typeof failure.code === "string" && wireCodePattern.test(failure.code) ? failure.code : undefined;
  const original = failure.status !== 500 && failure.status !== 401 && failure.status !== 403 &&
    typeof failure.message === "string" && failure.message !== message && failure.message !== code ? failure.message : undefined;
  const trace = typeof failure.requestId === "string" ? failure.requestId : undefined;
  if (!code && !original && !trace) return <>{message}</>;
  return <>{message}<details className="ms-failure-details">
    <summary>{t("errors.showDetails")}</summary>
    {code && <div>{t("errors.codeLabel")} <code>{code}</code></div>}
    {trace && <div>{t("errors.requestLabel")} <code>{trace}</code></div>}
    {original && <div>{t("errors.originalLabel")} <bdi>{original}</bdi></div>}
  </details></>;
}
