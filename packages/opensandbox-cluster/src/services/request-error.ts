import { problemBody, type Reason } from "../../error-contract";

/** Public v1 validation failures. Messages must never contain request values. */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly reason: Reason,
    readonly status = 400,
  ) {
    super(message);
  }
}
export class ConflictError extends RequestError {
  readonly code = "CONFLICT";
  constructor(message: string, reason: Reason) {
    super(message, reason, 409);
  }
}

/** The tunnel API historically reports INVALID_REQUEST even on conflicts. */
export function adminFailure(error: unknown, set: { status?: number | string }, tunnel = false) {
  if (error instanceof RequestError) {
    set.status = error.status;
    return problemBody(!tunnel && error instanceof ConflictError ? "CONFLICT" : "INVALID_REQUEST", error.message, {
      reason: error.reason,
    });
  }
  set.status = 400;
  return problemBody("INVALID_REQUEST", "invalid request");
}

/** Error names can also be controlled by upstream code. Do not persist arbitrary names. */
export function errorKind(error: unknown) {
  if (error instanceof DOMException && error.name === "TimeoutError") return "TimeoutError";
  if (error instanceof DOMException && error.name === "AbortError") return "AbortError";
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof TypeError) return "TypeError";
  return error instanceof Error ? "Error" : "UnknownError";
}
