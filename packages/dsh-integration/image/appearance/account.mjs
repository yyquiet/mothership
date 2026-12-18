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

/** Appends the account and device while letting native DSH continue to own the changing base title. */
export function decorateDocumentTitle(document = globalThis.document) {
  let base = document.title;
  let written = base;
  let suffix = "";
  let brand;
  // HTMLDocument.title collapses ASCII whitespace. Normalize writes to keep our observer idempotent.
  const clean = value => value?.replace(/[\t\n\f\r ]+/g, " ").trim();
  const sync = () => {
    if (document.title !== written) base = document.title;
    const native = base.replace(/(?:^|\s+[—–-]\s+)DeepSeek Harness$/i, "");
    written = (brand ? (native ? native + " — " : "") + brand : base) + suffix;
    // DSH updates the title from React effects; observing rather than replacing those effects preserves session titles.
    if (document.title !== written) document.title = written;
  };
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { subtree: true, childList: true, characterData: true });
  return {
    setBrand(title) {
      brand = clean(title);
      sync();
    },
    setName(name, workbenchName) {
      const accountName = clean(name), deviceName = clean(workbenchName);
      suffix = accountName ? `(${accountName}${deviceName ? "@" + deviceName : ""})` : "";
      sync();
    },
    dispose() {
      observer.disconnect();
      if (document.title === written) document.title = base;
    },
  };
}
