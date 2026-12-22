import { appExportBrowserPath, pluginBrowserBindingHeader } from "@mothership/plugins/contracts";
import { requestTrace, apiData, apiError } from "../api.mjs";
import { dshAppExportMethod } from "../../contracts.ts";
import { callPluginHost } from "../plugins/rpc.mjs";

function validJob(job) {
  return (
    requestTrace(job?.id) &&
    (job.pluginNames == null ||
      (Array.isArray(job.pluginNames) && job.pluginNames.every((name) => typeof name === "string")))
  );
}

export function createExportApi(connection, denied, fetcher = fetch) {
  let binding;
  const deny = () => {
    denied();
    throw { status: 403 };
  };
  async function read(path, body, signal) {
    if (body && !binding) deny();
    const timeout = AbortSignal.timeout(30000);
    signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const res = await fetcher(appExportBrowserPath + path, {
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Accept: "application/json",
        ...(binding && { [pluginBrowserBindingHeader]: binding }),
        ...(body && { "Content-Type": "application/json" }),
      },
    });
    if ([401, 403].includes(res.status)) {
      void res.body?.cancel().catch(() => {});
      // An enterprise selection can lose authorization while export access itself is still valid.
      if (res.status === 403 && body) {
        await list(AbortSignal.timeout(5000));
        throw { status: 403, code: "PERMISSION_DENIED" };
      }
      deny();
    }
    const tag = res.headers.get(pluginBrowserBindingHeader);
    const wire = await res.json().catch(() => null);
    signal?.throwIfAborted();
    if (!res.ok) {
      const error = apiError(wire, res);
      throw {
        status: res.status,
        code: error?.code,
        requestId: requestTrace(wire?.requestId),
        params: error?.details?.params,
      };
    }
    if (!tag || (binding && binding !== tag)) deny();
    const value = apiData(wire, res);
    binding = tag;
    return value;
  }
  const list = async (signal, offset = 0) => {
    if (!Number.isSafeInteger(offset) || offset < 0) throw { invalid: true };
    const data = await read(offset ? "?offset=" + offset : "", undefined, signal);
    if (
      !Array.isArray(data?.items) ||
      typeof data.enabled !== "boolean" ||
      !Number.isSafeInteger(data.limits?.maxBundles) ||
      !Number.isSafeInteger(data.limits?.maxBytes) ||
      !data.items.every(validJob)
    )
      throw { invalid: true };
    return data;
  };
  const jobPath = (id) => {
    if (!requestTrace(id)) throw { invalid: true };
    return "/" + id;
  };
  return {
    list,
    create: async (body) => {
      const result = await read("", body);
      if (!validJob(result?.job)) throw { invalid: true };
      return result;
    },
    download: (id) => appExportBrowserPath + jobPath(id) + "/download?binding=" + encodeURIComponent(binding),
    cancel: (id) => read(jobPath(id) + "/cancel", {}),
    async host(method, args = {}, signal) {
      if (!binding) deny();
      const timeout = AbortSignal.timeout(method === "preview" ? 600_000 : method === "projects" ? 60_000 : 10_000);
      const reply = await callPluginHost(
        connection,
        { installed: list },
        dshAppExportMethod,
        { ...args, binding, method },
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      ).catch((error) => {
        if ([401, 403].includes(error?.status)) deny();
        throw error;
      });
      if (reply.error)
        throw {
          code: reply.error,
          issue: reply.issue,
          packageName: reply.packageName,
          requestId: requestTrace(reply.requestId),
        };
      return reply.ok;
    },
  };
}
