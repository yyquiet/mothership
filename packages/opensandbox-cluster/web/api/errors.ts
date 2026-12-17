import {
  createRejectedHeader,
  type ErrorParams,
  nativeCreateReason,
  proxyErrorHeader,
  publicParams,
} from "../../error-contract";

export type LocalCode =
  | "NETWORK"
  | "TIMEOUT"
  | "CANCELLED"
  | "INVALID_RESPONSE"
  | "CREATE_UNKNOWN"
  | "INVALID_COMMAND"
  | "INVALID_ENV"
  | "SELECT_POOL"
  | "LEASE_CONFIG"
  | "PROVIDER_REQUIRED"
  | "DESTRUCTION_UNCONFIRMED"
  | "SESSION_EXPIRED"
  | "SERVER_DISCONNECTED"
  | "HEALTH_FAILED"
  | "DOWNLOAD_FAILED"
  | "STATUS_MISSING"
  | "REQUEST_FAILED";

/** Local failures never recover arbitrary text from exceptions. */
export class LocalError extends Error {
  constructor(
    readonly code: LocalCode,
    readonly requestId?: string,
  ) {
    super(code);
  }
}

export function failure(cause: unknown) {
  if (cause instanceof ClusterApiError || cause instanceof LocalError) return cause;
  if (cause instanceof Error && cause.name === "TimeoutError") return new LocalError("TIMEOUT");
  if (cause instanceof Error && cause.name === "AbortError") return new LocalError("CANCELLED");
  return new LocalError("REQUEST_FAILED");
}

export class ClusterApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly createRejected = false,
    readonly code?: string,
    readonly params?: ErrorParams,
    readonly requestId?: string,
    readonly native = false,
  ) {
    super(message);
  }
}

export type Failure = LocalError | ClusterApiError;

/** Older proxies also sent the rejection header after losing a node response. */
export function creationRejected(error: unknown, mode: string) {
  if (!(error instanceof ClusterApiError)) return false;
  const refused = error.status >= 400 && error.status < 500 && ![408, 499].includes(error.status);
  if (mode === "resources") return error.createRejected || refused || error.code === "CREATE_FAILED";
  return (
    error.createRejected &&
    (refused ||
      (error.native && error.status === 500 && error.code === "CREATE_FAILED") ||
      (!error.native && error.status === 503 && error.code === "PROXY_ERROR"))
  );
}

// Only reviewed literal diagnostics may be shown from older servers. Never infer a code or retry from text.
const published = new Set([
  "invalid cluster service credentials",
  "invalid request",
  "pool not found",
  "server not found",
  "allocation not found",
  "pool has servers or active sandbox bindings",
  "server has active sandbox bindings",
  "server with bindings cannot move pools",
  "capacity cannot be below current reservations",
  "max_sandboxes cannot be below current bindings",
  "server must be offline before switching to tunnel",
  "use the tunnel endpoint to switch a direct server",
  "pool is not active",
  "active pool required",
  "resource pools require v2 managed create",
  "pool has no available OpenSandbox Server",
  "no node has sufficient resources",
  "sandbox allocation already exists",
  "sandbox is already allocated in another pool",
  "invalid scheduling_mode",
  "invalid lease configuration",
  "invalid lease_seconds",
  "sandbox parameters differ",
  "released binding does not match receipt",
  "allocation released",
  "lease expired",
  "allocation changed; refresh before releasing",
  "allocation changed or creation already attempted",
  "node configuration changed",
  "remove pool servers and active bindings before changing scheduling_mode",
  "tunnel credential not found",
  "tunnel configuration is unavailable",
  "invalid workspace volume",
  "invalid If-Match",
  "invalid server id",
  "pool ID already exists",
  "server ID already exists",
  "max_sandboxes must be a positive integer",
  "max_sandboxes must be a non-negative integer",
  "workspace_root must be an absolute path",
  "workspace_root must not be the filesystem root or contain path traversal",
  "base_url is required for direct transport",
  "no capacity",
  "temporarily unavailable",
  "image pull failed",
  "sandbox start failed",
  "id is required",
  "name is required",
  "base_url is required",
  "api_key is required",
  "workspace_root is required",
  "pool_id is required",
]);

export function requestId(response: Response) {
  const id = response.headers.get("X-Request-Id");
  return id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id : undefined;
}

/** A native proxy may return the same code as Cluster. Trust only the Cluster marker on mixed routes. */
export async function readFailure(path: string, response: Response): Promise<ClusterApiError> {
  const native =
    /^\/api\/v1\/(?:sandboxes|servers)\/[^/]+\/proxy(?:\/|$)/.test(path) &&
    response.headers.get(proxyErrorHeader) !== "true";
  const body = (await response.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null;
  const data = native ? (body?.detail ?? body?.error ?? body) : body?.error;
  const value =
    data && typeof data === "object"
      ? (data as { code?: unknown; message?: unknown; details?: { params?: unknown } })
      : {};
  const code =
    typeof value.code === "string" && value.code.length <= 80 && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(value.code)
      ? value.code
      : undefined;
  const reason = native ? nativeCreateReason(value.code) : undefined;
  const params = reason ? { reason } : !native && code ? publicParams(code, value.details?.params) : undefined;
  const original =
    !native &&
    ![401, 403, 500].includes(response.status) &&
    typeof value.message === "string" &&
    published.has(value.message)
      ? value.message
      : undefined;
  return new ClusterApiError(
    original ?? `HTTP ${response.status}`,
    response.status,
    response.headers.get(createRejectedHeader) === "true",
    native ? (reason ? "CREATE_FAILED" : undefined) : code,
    params,
    requestId(response),
    native,
  );
}
