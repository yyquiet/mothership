import { apiData, apiError, requestTrace } from "../api.mjs";
import { createRuntimeCredential } from "../runtime-credential.mjs";

/** Read-only distribution limits are independent of both submission and export permissions. */
export async function readInspectionLimits(signal) {
  return runtimeRequest("/limits", { signal }).catch(() => {
    throw Object.assign(Error("limits-unavailable"), { code: "limits-unavailable" });
  });
}

/** Refresh the bound instance credential per part. No redirect may carry either credential elsewhere. */
export async function runtimeRequest(
  path,
  { signal, handoff, json, bytes, digest },
  credentials = createRuntimeCredential(),
) {
  const { token } = await credentials.read();
  const response = await fetch(new URL("/api/v1/runtime/app-exports" + path, credentials.origin), {
    method: bytes ? "PUT" : json ? "POST" : "GET",
    signal: AbortSignal.any([signal, AbortSignal.timeout(bytes ? 180_000 : 60_000)]),
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: {
      Authorization: "Bearer " + token,
      ...(handoff && { "x-mothership-export-token": handoff }),
      ...(json && { "Content-Type": "application/json" }),
      ...(bytes && {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.length),
        "x-mothership-part-sha256": digest,
      }),
    },
    body: bytes ?? (json && JSON.stringify(json)),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = apiError(body, response);
    throw Object.assign(Error("runtime-unavailable"), {
      status: response.status,
      code: error?.code,
      requestId: error && requestTrace(body.requestId),
    });
  }
  return apiData(body, response);
}
