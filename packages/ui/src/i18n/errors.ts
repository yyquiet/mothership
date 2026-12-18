import { ApiError, ApiProtocolError } from "@mothership/api/client";
import { httpErrors } from "@mothership/api/contracts";
import { defaultLanguage, translate, translations, type MessageKey } from "./registry";

/** Defer rendering client-side failures kept by React Query until the user sees them. */
export class MessageError extends Error {
  constructor(readonly key: MessageKey) { super(translate(key)); }
}

/** A generic HTTP code may carry a more specific server explanation. Preserve it until the API distinguishes the cause. */
export function errorMessage(error: Error): string;
export function errorMessage(error: Error | undefined | null): string | undefined;
export function errorMessage(error: Error | undefined | null) {
  if (!error) return undefined;
  if (error instanceof MessageError) return translate(error.key);
  if (error.name === "TimeoutError") return translate("errors.timeout");
  if (error instanceof TypeError && /failed to fetch|load failed|networkerror/i.test(error.message)) return translate("errors.network");
  if (error instanceof ApiProtocolError) return translate("errors.protocol", { status: error.status });
  if (!(error instanceof ApiError)) return error.message;
  const message = error.message || translate("console.requestFailed", { status: error.status });
  if (!error.code) return message;
  const fallback = httpErrors[error.status as keyof typeof httpErrors];
  // Plugin review uses a single code for publication failures. Only 409 indicates a changed release.
  if (error.code === "PUBLICATION_CONFLICT" && error.status !== 409) {
    if (error.status === 403) return translate("errors.PERMISSION_DENIED");
    if (error.status === 422) return translate("plugins.publicationCheckFailedVerifyPinnedDependencies");
    return fallback && error.message === fallback[1] ? translate(`errors.${fallback[0]}`) : message;
  }
  if (fallback?.[0] === error.code && error.message && error.message !== fallback[1] && error.message !== error.code) return error.message;
  const key = `errors.${error.code}`;
  if (!/^[A-Z][A-Z0-9_]*$/.test(error.code) || !translations.exists(key)) return message;
  const summary = translations.t(key);
  if (error.code === "EXTENSION_CONTRACT_INVALID" || error.code === "EXTENSION_CONFIG_INVALID") {
    const location = (error.details as { location?: unknown } | undefined)?.location;
    return typeof location === "string" ? translate("errors.detail", { summary, detail: location }) : summary;
  }
  // These codes currently cover multiple actionable causes. Keep the safe detail until #50 splits them.
  if (["NO_ELIGIBLE_NODE", "OPERATION_UNKNOWN", "OPERATION_IDENTITY_CHANGED", "MAINTENANCE", "UPSTREAM_MISSING", "INVALID_CUSTOM_TAG"].includes(error.code)
    && error.message && error.message !== error.code && error.message !== summary) {
    if (translations.language === defaultLanguage && /\p{Script=Han}/u.test(error.message)) return error.message;
    return translate("errors.detail", { summary, detail: error.message });
  }
  return summary;
}
