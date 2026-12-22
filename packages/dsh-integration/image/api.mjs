function traced(body, response) {
  const trace = response.headers.get("X-Request-Id");
  return /^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") ?? "") &&
    typeof body?.requestId === "string" && body.requestId.trim().length > 0 &&
    !Object.hasOwn(body, "pagination") && (trace === null || trace === body.requestId);
}

/** Unwrap platform JSON for the standalone Host and browser bundles, including null command results. */
export function apiData(body, response) {
  if (![200, 201, 202].includes(response.status) || !traced(body, response) ||
      !Object.hasOwn(body, "data") || Object.hasOwn(body, "error"))
    throw Error("Invalid Mothership API response");
  return body.data;
}

/** Malformed gateway responses cannot authorize revocation or other error-specific recovery. */
export function apiError(body, response) {
  const error = body?.error;
  if (response.status < 400 || !traced(body, response) || Object.hasOwn(body, "data") || typeof error?.code !== "string" ||
      !/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(error.code) || typeof error.message !== "string" || !error.message.trim())
    return null;
  return error;
}

/** Only platform-generated UUIDs are safe to show. Operation IDs never double as HTTP traces. */
export function requestTrace(value) {
  return typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value : undefined;
}

/** Project the gateway failure before retaining it in a view. Status remains authoritative for access and retries. */
export async function gatewayFailure(response) {
  const { status } = response;
  // Never let a stalled error body turn a known denial into a transport timeout.
  if (status === 401 || status === 403) {
    void response.body?.cancel().catch(() => {});
    return { status };
  }
  const body = await response.json().catch(() => null);
  const error = apiError(body, response);
  if (!error) return { status };
  const requestId = requestTrace(body.requestId);
  return { status, ...(status !== 500 && { code: error.code }), ...(requestId && { requestId }) };
}
