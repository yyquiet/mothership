import type { ApiFailure, ApiPage, ApiSuccess, Pagination } from "@mothership/api/contracts";

function reply(body: ApiSuccess<unknown> | ApiPage<unknown> | ApiFailure, init: ResponseInit) {
  const headers = new Headers(init.headers);
  headers.set("X-Request-Id", body.requestId);
  return Response.json(body, { ...init, headers });
}

/** Browser fixtures use a fresh transport ID even when an operation is retried. */
export function success(data: unknown, init: ResponseInit = {}) {
  return reply({ data, requestId: crypto.randomUUID() }, init);
}

/** Mirrors a paginated list without coupling fixtures to the server implementation. */
export function page(data: unknown[], pagination: Pagination) {
  return reply({ data, pagination, requestId: crypto.randomUUID() }, {});
}

/** Creates an ordinary failure in the same format as pre-download errors. */
export function failure(status: number, code: string, message: string, details?: ApiFailure["error"]["details"]) {
  return reply({ error: { code, message, details }, requestId: crypto.randomUUID() }, { status });
}
