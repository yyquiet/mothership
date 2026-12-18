import { ApiError, ApiProtocolError } from "@mothership/api/client";
import { httpErrors, parameterFields, projectErrorParams, wireCodePattern } from "@mothership/api/contracts";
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
  return failureMessage(error);
}

/** A domain-projected public diagnostic from an API error or stored record.
 * Never pass provider exceptions or credentials as the fallback message. */
export type PublicFailure = {
  code?: string | null;
  message?: string | null;
  status?: number;
  requestId?: string;
  details?: unknown;
};

function interpolation(params: NonNullable<ReturnType<typeof projectErrorParams>>) {
  const values: Record<string, number | string> = {};
  const number = new Intl.NumberFormat(translations.language);
  // i18next selects plural forms from the raw count, independently of the formatted display value.
  const count = params.limit ?? params.maxFiles;
  if (count !== undefined) values.count = count;
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "number") continue;
    if (key === "maxBytes") {
      const unit = value % 1048576 === 0 ? 1048576 : value % 1024 === 0 ? 1024 : 1;
      values[key] = number.format(value / unit) + (unit === 1048576 ? " MiB" : unit === 1024 ? " KiB" : " B");
    } else {
      values[key] = key === "count" || key === "upstreamStatus" ? value : number.format(value);
    }
  }
  return values;
}

/** Format at render time. Only code-specific public fields may reach i18next. */
export function failureMessage(error: PublicFailure): string {
  if (error.status === 500) return translate("errors.INTERNAL_ERROR");
  // A legacy or unknown denial may carry a protected name. Translate its status without echoing the body.
  const denied = error.status === 401 || error.status === 403;
  const original = !denied && typeof error.message === "string" && error.message.trim() ? error.message : undefined;
  const message = denied ? translate(error.status === 401 ? "errors.UNAUTHENTICATED" : "errors.PERMISSION_DENIED")
    : original || (error.status ? translate("console.requestFailed", { status: error.status }) : translate("errors.operationFailed"));
  if (!error.code || !wireCodePattern.test(error.code)) return message;
  const fallback = httpErrors[error.status as keyof typeof httpErrors];
  // Plugin review uses a single code for publication failures. Only 409 indicates a changed release.
  if (error.code === "PUBLICATION_CONFLICT" && error.status !== 409) {
    if (error.status === 403) return translate("errors.PERMISSION_DENIED");
    if (error.status === 422) return translate("plugins.publicationCheckFailedVerifyPinnedDependencies");
    return fallback && original === fallback[1] ? translate(`errors.${fallback[0]}`) : message;
  }
  if ((error.status === 401 && error.code === "UNAUTHENTICATED") ||
      (error.status === 403 && error.code === "PERMISSION_DENIED")) return translate(`errors.${error.code}`);
  if (fallback?.[0] === error.code && original && original !== fallback[1] && original !== error.code) return original;
  const key = `errors.${error.code}`;
  if (!translations.exists(key)) return message;
  const details = error.details;
  const params = projectErrorParams(error.code, details && typeof details === "object" && Object.hasOwn(details, "params")
    ? (details as { params?: unknown }).params : undefined);
  if (params?.reason) {
    const variant = key + "_" + params.reason;
    if (translations.exists(variant)) return translations.t(variant);
  }
  if (Object.hasOwn(parameterFields, error.code) && !params) return message;
  const summary = translations.t(key, params ? interpolation(params) : {});
  if (error.code === "EXTENSION_CONTRACT_INVALID" || error.code === "EXTENSION_CONFIG_INVALID") {
    const location = params?.location ?? projectErrorParams(error.code, details)?.location;
    if (location === "manifest.json.server") return translate("errors.EXTENSION_SDK_WORKER_INCOMPATIBLE");
    if (location) return translate("errors.detail", { summary, detail: location });
  }
  // Older responses can carry actionable detail without a structured subtype.
  if (["NO_ELIGIBLE_NODE", "OPERATION_UNKNOWN", "OPERATION_IDENTITY_CHANGED", "MAINTENANCE", "UPSTREAM_MISSING", "INVALID_CUSTOM_TAG"].includes(error.code)
    && original && original !== error.code && original !== summary) {
    if (translations.language === defaultLanguage && /\p{Script=Han}/u.test(original)) return original;
    return translate("errors.detail", { summary, detail: original });
  }
  return summary;
}
