import { dshResourceBindingHeader, dshResourceViewerPath } from "../../contracts.ts";
import { apiData } from "../api.mjs";

/** Keeps the gateway-bound account in memory; a newer read or disposal invalidates older responses. */
export function createWorkbenchAccount(fetcher = fetch) {
  let snapshot = null;
  let failure;
  let controller;
  let disposed = false;
  const subscribers = new Set();
  const publish = (value, key) => {
    failure = key;
    snapshot = value;
    for (const listener of subscribers) listener();
  };
  return {
    getSnapshot: () => snapshot,
    getFailure: () => failure,
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    async refresh() {
      if (disposed) return;
      controller?.abort();
      const current = controller = new AbortController();
      try {
        const response = await fetcher(dshResourceViewerPath + "/account", {
          method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { Accept: "application/json" },
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(10_000)]),
        });
        if (!response.ok) {
          if (!current.signal.aborted) publish(null, [401, 403].includes(response.status)
            ? "workspaceAccessExpiredOpenTheWorkspaceAgain" : "workspaceAccountUnavailable");
          return;
        }
        const data = apiData(await response.json(), response);
        if (!data || !["name", "email", "organizationName"].every(key => typeof data[key] === "string"))
          throw new Error("Invalid workbench account");
        const binding = response.headers.get(dshResourceBindingHeader);
        const label = data.workbench;
        const workbench = ["local", "cloud"].includes(label?.source) && typeof label?.name === "string" && label.name.trim()
          ? { source: label.source, name: label.name } : undefined;
        if (!current.signal.aborted) publish({ name: data.name, email: data.email, organizationName: data.organizationName,
          ...(binding && { binding }), ...(workbench && { workbench }) });
      } catch {
        if (!current.signal.aborted) publish(null, "workspaceAccountUnavailable");
      }
    },
    dispose() {
      disposed = true;
      controller?.abort();
      publish(null);
      subscribers.clear();
    },
  };
}
