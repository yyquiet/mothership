import { dshResourceBindingHeader, dshResourceViewerPath } from "../../contracts.ts";
import { apiData } from "../api.mjs";

/** Keeps the gateway-bound account in memory; a newer read or disposal invalidates older responses. */
export function createWorkbenchAccount(fetcher = fetch, onDenied = () => {}) {
  let snapshot = null;
  let failure;
  let controller;
  let disposed = false;
  let retryOnConnection = false;
  let reading = false;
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
    revoke() {
      if (disposed) return;
      disposed = true;
      controller?.abort();
      publish(null, "workspaceAccessExpiredOpenTheWorkspaceAgain");
    },
    beginConnectionCheck(recovering = false) {
      const checked = controller;
      const retry = retryOnConnection;
      return () => {
        // Supersede a read still pending across a real reconnect, never an ordinary focus refresh.
        if ((recovering && reading) || (retry && checked === controller)) return this.refresh();
      };
    },
    async refresh() {
      if (disposed) return;
      retryOnConnection = false;
      reading = true;
      controller?.abort();
      const current = controller = new AbortController();
      try {
        const response = await fetcher(dshResourceViewerPath + "/account", {
          method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { Accept: "application/json" },
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(10_000)]),
        });
        if (!response.ok) {
          if (current.signal.aborted) return;
          const denied = response.status === 401 || response.status === 403;
          retryOnConnection = response.status === 401 || response.status === 503;
          if (denied) onDenied(response.status);
          publish(null, denied ? "workspaceAccessExpiredOpenTheWorkspaceAgain" : "workspaceAccountUnavailable");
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
      } finally {
        if (controller === current) reading = false;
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
