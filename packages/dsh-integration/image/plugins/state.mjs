import { requestTrace } from "../api.mjs";
import { pluginReason } from "./failures.mjs";

const timeoutMs = 30_000;

/** Keeps one mounted view's reads cancelable and fences late completions, including timers delayed in a background tab. */
export function createMarketState({ now = () => performance.now() } = {}) {
  let snapshot = {};
  const listeners = new Set();
  const pending = new Map();
  function publish(next) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  function cancel(channel) {
    const req = pending.get(channel);
    if (!req) return;
    pending.delete(channel);
    clearTimeout(req.timer);
    req.controller.abort();
  }
  function reset(denied = false) {
    for (const key of pending.keys()) cancel(key);
    publish(denied ? { denied: true } : {});
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset,
    clear(channel) {
      cancel(channel);
      const next = { ...snapshot };
      delete next[channel];
      publish(next);
    },
    /** Discard only the rejected current pair while keeping unrelated authorized catalog entries visible. */
    removeCatalogVersion(target) {
      const list = snapshot.list;
      if (list?.status !== "ready") return;
      const retained = list.data.rows.filter(
        (row) => row.resourceId !== target.resourceId || row.versionId !== target.versionId,
      );
      if (retained.length === list.data.rows.length) return;
      const next = {
        ...snapshot,
        versionUnavailable: true,
        list: { status: "ready", data: { ...list.data, rows: retained } },
      };
      // The current dialog owns any in-flight detail read; preserve already resolved content for other IDs.
      for (const channel of ["detail", "history", "installHistory"]) {
        const value = snapshot[channel]?.data;
        const matches = (row) => row.resourceId === target.resourceId && row.versionId === target.versionId;
        if (value && !(Array.isArray(value) ? value.some(matches) : matches(value))) continue;
        cancel(channel);
        delete next[channel];
      }
      publish(next);
    },
    async read(channel, load, background = false) {
      if (snapshot.denied || (background && pending.has(channel))) return;
      const prior = snapshot[channel];
      const retry = background && (prior?.retryBackground || (prior?.status === "ready" && !!prior.data))
        ? { retryBackground: true } : {};
      cancel(channel);
      const req = { controller: new AbortController(), deadline: now() + timeoutMs };
      const finish = (value) => {
        if (pending.get(channel) !== req) return;
        cancel(channel);
        publish({ ...snapshot, [channel]: value });
      };
      pending.set(channel, req);
      req.timer = setTimeout(() => finish({ status: "error", failure: { timeout: true }, ...retry }), timeoutMs);
      if (!background || snapshot[channel]?.status !== "ready")
        publish({
          ...snapshot,
          ...(channel === "list" && { versionUnavailable: false }),
          [channel]: { status: "loading", ...retry },
        });
      try {
        const data = await load(req.controller.signal);
        finish(now() >= req.deadline ? { status: "error", failure: { timeout: true }, ...retry } : { status: "ready", data });
      } catch (error) {
        if (pending.get(channel) !== req) return;
        if (error?.status === 401 || error?.status === 403) reset(true);
        else {
          const status = error?.status;
          const code = pluginReason(error?.code);
          const requestId = requestTrace(error?.requestId);
          const failure = {
            ...(Number.isInteger(status) && { status }),
            ...(code && { code }), ...(requestId && { requestId }),
            ...(error?.invalid === true && { invalid: true }),
            ...(code && error.wireCode === code.toUpperCase().replaceAll("-", "_") && { wireCode: error.wireCode }),
          };
          finish(status === 404 ? { status: "unavailable", ...((requestId || code) && { failure }) }
            : { status: "error", failure, ...retry });
        }
      }
    },
  };
}
