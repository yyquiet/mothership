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
    async read(channel, load) {
      if (snapshot.denied) return;
      cancel(channel);
      const req = { controller: new AbortController(), deadline: now() + timeoutMs };
      const finish = (value) => {
        if (pending.get(channel) !== req) return;
        cancel(channel);
        publish({ ...snapshot, [channel]: value });
      };
      pending.set(channel, req);
      req.timer = setTimeout(() => finish({ status: "error" }), timeoutMs);
      publish({ ...snapshot, [channel]: { status: "loading" } });
      try {
        const data = await load(req.controller.signal);
        finish(now() >= req.deadline ? { status: "error" } : { status: "ready", data });
      } catch (error) {
        if (pending.get(channel) !== req) return;
        if (error?.status === 401 || error?.status === 403) reset(true);
        else finish({ status: error?.status === 404 ? "unavailable" : "error" });
      }
    },
  };
}
