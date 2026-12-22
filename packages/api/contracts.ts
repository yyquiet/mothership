import type { FailureParams } from "./error-params";
export { projectErrorParams, parameterFields, parameterReasons, type FailureParams } from "./error-params";

/** Normalized codes must also be readable by independently released clients. */
export const wireCodePattern = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** One-based, filtered page coordinates; total counts items across all pages. */
export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
}

/** Response identity belongs to this HTTP attempt, independently of any operation ID. */
export interface ApiSuccess<T> {
  data: T;
  requestId: string;
}

/** Page metadata is a sibling of the returned collection. */
export interface ApiPage<T> extends ApiSuccess<T[]> {
  pagination: Pagination;
}

/** Outbound projection. Clients still validate received details as unknown. */
export interface PublicErrorDetails {
  params?: FailureParams;
  binding?: unknown;
  location?: unknown;
  diagnostic?: unknown;
}

/** Clients branch on code and HTTP status, never on translated text. */
export interface ApiFailure {
  error: { code: string; message: string; details?: PublicErrorDetails };
  requestId: string;
}

/** Default stable codes and safe descriptions for HTTP failures. */
export const httpErrors = {
  400: ["INVALID_REQUEST", "请求格式错误"],
  401: ["UNAUTHENTICATED", "请重新登录"],
  403: ["PERMISSION_DENIED", "没有操作权限"],
  404: ["NOT_FOUND", "资源不存在"],
  405: ["METHOD_NOT_ALLOWED", "请求方法不受支持"],
  409: ["CONFLICT", "资源状态已变化"],
  413: ["PAYLOAD_TOO_LARGE", "请求内容过大"],
  415: ["UNSUPPORTED_MEDIA_TYPE", "请求内容类型不受支持"],
  422: ["VALIDATION_FAILED", "请求参数无效"],
  425: ["NOT_READY", "服务尚未就绪"],
  429: ["RATE_LIMITED", "请求过于频繁"],
  500: ["INTERNAL_ERROR", "服务内部错误"],
  502: ["BAD_GATEWAY", "上游服务异常"],
  503: ["UNAVAILABLE", "服务暂不可用"],
  504: ["GATEWAY_TIMEOUT", "上游服务超时"],
} as const;

export const sharedReasons = ["INVALID_ORIGIN", "IDEMPOTENCY_CONFLICT", "SIGN_IN_REQUIRED", "OPERATION_BUSY", "BUSY"] as const;

/** Shared reasons may be used by any feature without a second registration. */
export type CommonErrorCode = (typeof httpErrors)[keyof typeof httpErrors][0] | typeof sharedReasons[number];

/** Domain reasons retain their spelling in storage and native protocols. */
export function wireCode(reason: string) {
  return reason.replaceAll("-", "_").toUpperCase();
}

/** Fail CI if separate modules declare the same public reason. */
export function checkErrorCodes(groups: Record<string, readonly string[]>) {
  const owners = new Map<string, string>();
  const common = [...Object.values(httpErrors).map(([code]) => code), ...sharedReasons];
  for (const [owner, reasons] of Object.entries({ ...groups, common })) {
    for (const reason of reasons) {
      const code = wireCode(reason);
      if (!wireCodePattern.test(code)) throw new Error(`Invalid API code: ${reason}`);
      if (owners.has(code)) throw new Error(`Duplicate API code ${code}: ${owners.get(code)}, ${owner}`);
      owners.set(code, owner);
    }
  }
}
