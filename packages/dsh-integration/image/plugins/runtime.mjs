import { apiData, apiError } from "../api.mjs";
import { validId } from "../plugin-ledger.mjs";
import { workspaceDenial } from "../plugin-policy.mjs";
import { createRuntimeCredential } from "../runtime-credential.mjs";

/** Accesses fixed runtime routes using the bound Host credential and caller lifetime. */
export function runtimeClient(signal, credentials = createRuntimeCredential()) {
  async function request(path, body, requestSignal = signal) {
    const { origin } = credentials;
    const { token } = await credentials.read().catch(() => { throw Object.assign(Error("runtime-unavailable"), { code: "runtime-unavailable" }); });
    const response = await fetch(new URL("/api/v1/runtime/plugins" + path, origin), {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([signal, requestSignal, AbortSignal.timeout(60000)]),
    });
    if (!response.ok) {
      if (response.status === 404 && /^\/catalog\/[^/]+\/versions\/[^/]+$/.test(path)) {
        const json = response.headers.get("content-type")?.split(";")[0].trim() === "application/json";
        const code = json && apiError(await response.json().catch(() => null), response)?.code;
        if (code === "VERSION_UNAVAILABLE")
          throw Object.assign(Error("version-unavailable"), { code: "version-unavailable", status: 404 });
        if (!response.bodyUsed) await response.body?.cancel();
        throw Object.assign(Error("runtime-unavailable"), { code: "runtime-unavailable", status: 503 });
      }
      const denied = await workspaceDenial(response);
      if (!response.bodyUsed) await response.body?.cancel();
      if (denied)
        throw Object.assign(Error("workspace-denied"), {
          code: "workspace-denied",
          status: 403,
          binding: denied.binding,
        });
      throw Object.assign(Error("runtime-unavailable"), { status: response.status });
    }
    return response;
  }
  async function json(path, body, requestSignal) {
    const response = await request(path, body, requestSignal);
    return apiData(await response.json(), response);
  }
  const versionPath = (id, version) => {
    if (!validId(id) || !validId(version)) throw Error("invalid-request");
    return "/catalog/" + id + "/versions/" + version;
  };
  return {
    // Enrollment rotation changes the source; routine short-token renewal keeps this ledger identity.
    binding: credentials.binding,
    instanceId: credentials.instanceId,
    policy: (body) => json("/policy", body),
    required: () => json("/required"),
    limits: async () => {
      try { return await json("/limits"); }
      catch (error) {
        if ([401, 403].includes(error?.status)) throw error;
        throw Object.assign(Error("limits-unavailable"), { code: "limits-unavailable", status: error?.status });
      }
    },
    context: () => json("/context"),
    exact: async (id, version) => json(versionPath(id, version)),
    download: (id, version) => request(versionPath(id, version) + "/download"),
    receipt: (body, requestSignal) => json("/receipts", body, requestSignal),
  };
}
