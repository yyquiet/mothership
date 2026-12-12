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
