import { dshResourceBindingHeader, dshResourceViewerPath } from "../../contracts.ts";

/** Keeps the gateway-bound account in memory; a newer read or disposal invalidates older responses. */
export function createWorkbenchAccount(fetcher = fetch) {
  let snapshot = null;
  let controller;
  let disposed = false;
  const subscribers = new Set();
  const publish = value => {
    snapshot = value;
    for (const listener of subscribers) listener();
  };
  return {
    getSnapshot: () => snapshot,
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
        if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
          throw new Error("Workbench account unavailable");
        const data = await response.json();
        if (!data || !["name", "email", "organizationName"].every(key => typeof data[key] === "string"))
          throw new Error("Invalid workbench account");
        const binding = response.headers.get(dshResourceBindingHeader);
        if (!current.signal.aborted) publish({ name: data.name, email: data.email, organizationName: data.organizationName,
          ...(binding && { binding }) });
      } catch {
        if (!current.signal.aborted) publish(null);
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

/** Appends an account suffix while letting native DSH continue to own the changing base title. */
export function decorateDocumentTitle(document = globalThis.document) {
  let base = document.title;
  let written = base;
  let suffix = "";
  const sync = () => {
    if (document.title !== written) base = document.title;
    written = base + suffix;
    // DSH updates the title from React effects; observing rather than replacing those effects preserves session titles.
    if (document.title !== written) document.title = written;
  };
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { subtree: true, childList: true, characterData: true });
  return {
    setName(name) {
      // HTMLDocument.title collapses ASCII whitespace; match its readback to avoid observing our own writes as new titles.
      suffix = name ? `(${name.replace(/[\t\n\f\r ]+/g, " ")})` : "";
      sync();
    },
    dispose() {
      observer.disconnect();
      if (document.title === written) document.title = base;
    },
  };
}
