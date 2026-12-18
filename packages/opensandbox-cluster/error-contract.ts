/** Wire contract shared by the two independent Cluster builds. No server or UI imports. */
export const reasons = {
  UNAUTHORIZED: [],
  FORBIDDEN: ["SERVICE_ONLY"],
  INVALID_REQUEST: [
    "REQUIRED_FIELD",
    "INVALID_BODY",
    "INVALID_MODE",
    "INVALID_TAGS",
    "LEASE_CONFIG",
    "LEASE_INVALID",
    "LEASE_LIMIT",
    "POOL_INACTIVE",
    "POOL_MISSING",
    "SERVER_MISSING",
    "ADDRESS_REQUIRED",
    "WORKSPACE_ROOT",
    "COUNT_LIMIT",
    "RESOURCE_LIMIT",
    "TUNNEL_UNAVAILABLE",
    "TUNNEL_CREDENTIAL",
    "TUNNEL_ONLINE",
    "SERVER_ID",
    "INVALID_ETAG",
    "INVALID_VOLUME",
    "MANAGED_ONLY",
    "ID_IN_USE",
  ],
  CONFLICT: ["POOL_IN_USE", "SERVER_IN_USE", "BELOW_RESERVATIONS", "TUNNEL_REQUIRED", "TUNNEL_ONLINE"],
  NOT_FOUND: ["POOL_MISSING", "SERVER_MISSING", "ALLOCATION_MISSING"],
  NO_CAPACITY: ["POOL_INACTIVE", "OTHER_POOL", "RESOURCE_POOL", "NO_SLOT", "NO_RESOURCES"],
  ALLOCATION_EXISTS: [],
  ALLOCATION_CHANGED: [],
  ALLOCATION_RELEASED: [],
  ALLOCATION_INACTIVE: [],
  IDEMPOTENCY_CONFLICT: ["RECEIPT_MISMATCH"],
  LEASE_EXPIRED: [],
  CREATE_UNKNOWN: [],
  RECONCILIATION_FAILED: [],
  CREATE_FAILED: ["IMAGE_PULL", "START_FAILED"],
  NODE_REQUEST_FAILED: [],
  INVALID_NODE_RESPONSE: [],
  SERVER_DISCONNECTED: [],
  SERVER_UNHEALTHY: [],
  DESTRUCTION_UNCONFIRMED: [],
  SANDBOX_BOUND: [],
  PROXY_ERROR: [
    "INVALID_ETAG",
    "INVALID_VOLUME",
    "SERVER_DISCONNECTED",
    "SERVER_UNHEALTHY",
    "ALLOCATION_INACTIVE",
    "PROXY_TIMEOUT",
    "PROXY_FORBIDDEN",
    "ALLOCATION_MISSING",
    "SERVER_MISSING",
    "INVALID_BODY",
  ],
  PRECONDITION_FAILED: [],
  INTERNAL_ERROR: [],
  WS_UPGRADE_REQUIRED: [],
  WS_CAPACITY: [],
  WS_HANDSHAKE_FAILED: [],
} as const;
export type ClusterCode = keyof typeof reasons;
export type Reason = (typeof reasons)[ClusterCode][number];
export type ErrorParams = { reason?: Reason; limit?: number; upstreamStatus?: number };

export function isClusterCode(code: unknown): code is ClusterCode {
  return typeof code === "string" && Object.hasOwn(reasons, code);
}

/** Only flat, explicitly authorized values may cross either boundary. */
export function publicParams(code: string, input: unknown): ErrorParams | undefined {
  if (!isClusterCode(code) || !input || typeof input !== "object" || Array.isArray(input)) return;
  const params: ErrorParams = {};
  if (
    "reason" in input &&
    Object.hasOwn(input, "reason") &&
    (reasons[code] as readonly unknown[]).includes(input.reason)
  ) {
    params.reason = input.reason as Reason;
    if (
      params.reason === "LEASE_LIMIT" &&
      "limit" in input &&
      Object.hasOwn(input, "limit") &&
      typeof input.limit === "number" &&
      Number.isSafeInteger(input.limit) &&
      input.limit >= 60
    )
      params.limit = input.limit;
  }
  if (
    (code === "NODE_REQUEST_FAILED" || code === "CREATE_FAILED") &&
    "upstreamStatus" in input &&
    Object.hasOwn(input, "upstreamStatus") &&
    typeof input.upstreamStatus === "number" &&
    Number.isInteger(input.upstreamStatus) &&
    input.upstreamStatus >= 400 &&
    input.upstreamStatus <= 599
  )
    params.upstreamStatus = input.upstreamStatus;
  return Object.keys(params).length ? params : undefined;
}

export function problemBody(code: ClusterCode, message: string, input?: ErrorParams) {
  const params = publicParams(code, input);
  return { error: { code, message, ...(params && { details: { params } }) } };
}

/** Only Cluster-authored failures on mixed native proxy routes carry this marker. */
export const proxyErrorHeader = "X-Cluster-Error";
export const createRejectedHeader = "X-Cluster-Create-Rejected";

/** Legacy diagnostics are untrusted. Preserve only reviewed, literal health summaries. */
export function healthDiagnostic(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  return /^HTTP [345]\d\d$/.test(value) || value === "connection lease expired" ? value : "health check failed";
}

export function nativeCreateReason(code: unknown): "START_FAILED" | "IMAGE_PULL" | undefined {
  if (code === "DOCKER::SANDBOX_START_FAILED") return "START_FAILED";
  if (code === "DOCKER::SANDBOX_IMAGE_PULL_FAILED") return "IMAGE_PULL";
}

/** Historical text is not a retry signal. Only the observed state determines the public summary. */
function allocationFailure(state: string, hasFailure: boolean): ClusterCode | undefined {
  if (state === "failed") return "CREATE_FAILED";
  if (state === "uncertain") return "CREATE_UNKNOWN";
  if (hasFailure && (state === "creating" || state === "releasing")) return "RECONCILIATION_FAILED";
  return;
}

export function failureFields(state: string, hasFailure: boolean) {
  const code = allocationFailure(state, hasFailure);
  return code ? { failure_code: code } : {};
}
