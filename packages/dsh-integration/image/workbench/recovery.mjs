const delays = [2000, 4000, 8000, 15000];
const durationMs = 180_000;
const checkTimeoutMs = 5000;
const terminal = new Set(["denied", "exhausted", "error"]);

/** Supervises one native connection at a time with a bounded retry window per foreground visit. */
export function createWorkbenchRecovery({ connect, check, online = () => true, visible = () => true, now = Date.now,
  schedule = setTimeout, cancel = clearTimeout }) {
  let snapshot = { status: undefined, attempt: 0 };
  const listeners = new Set();
  let started = false, disposed = false, deadline, deadlineTimer, retryTimer, checkTimer;
  let sequence = 0, nextDelay = 0, stopConnection, pendingCheck;
  const available = () => visible() && online();
  let wasHidden = false;
  const publish = (status, attempt = snapshot.attempt) => {
    snapshot = { status, attempt };
    for (const listener of listeners) listener();
  };
  const clear = timer => { if (timer !== undefined) cancel(timer); };
  function cancelAttempt(stopNative = true) {
    if (stopNative || pendingCheck) sequence++;
    clear(retryTimer); retryTimer = undefined;
    clear(checkTimer); checkTimer = undefined;
    pendingCheck?.abort(); pendingCheck = undefined;
    if (stopNative) {
      const stop = stopConnection;
      stopConnection = undefined;
      stop?.();
    }
  }
  function finish(status) {
    cancelAttempt();
    clear(deadlineTimer); deadlineTimer = undefined;
    publish(status);
  }
  function expired() {
    if (deadline !== undefined && now() >= deadline) { finish("exhausted"); return true; }
    return false;
  }
  function resetWindow() {
    clear(deadlineTimer); deadlineTimer = undefined;
    deadline = undefined;
    nextDelay = 0;
  }
  function beginOutage() {
    if (deadline !== undefined) return;
    deadline = now() + durationMs;
    deadlineTimer = schedule(() => finish("exhausted"), durationMs);
  }
  function retry() {
    if (disposed || terminal.has(snapshot.status) || expired()) return;
    if (!available()) { publish("paused"); return; }
    publish("connecting");
    const delay = delays[Math.min(nextDelay, delays.length - 1)];
    retryTimer = schedule(() => { retryTimer = undefined; nextDelay++; void attempt(); }, delay);
  }
  function lost() {
    if (disposed || terminal.has(snapshot.status)) return;
    cancelAttempt();
    beginOutage();
    retry();
  }
  function open() {
    if (disposed || terminal.has(snapshot.status) || expired()) return;
    if (!available()) { beginOutage(); publish("paused"); return; }
    const current = ++sequence;
    const stop = connect({
      ready() {
        if (disposed || current !== sequence || terminal.has(snapshot.status) || expired()) return;
        resetWindow();
        publish("connected", 0);
      },
      lost() { if (!disposed && current === sequence) lost(); },
    });
    if (current === sequence) stopConnection = stop;
    else stop?.();
  }
  async function attempt() {
    if (disposed || terminal.has(snapshot.status) || pendingCheck || stopConnection || expired()) return;
    if (!available()) { publish("paused"); return; }
    const current = ++sequence;
    const controller = pendingCheck = new AbortController();
    publish("connecting", snapshot.attempt + 1);
    checkTimer = schedule(() => {
      if (pendingCheck !== controller) return;
      cancelAttempt();
      retry();
    }, Math.min(checkTimeoutMs, Math.max(0, deadline - now())));
    try {
      const result = await check(controller.signal);
      if (disposed || current !== sequence || controller.signal.aborted || expired()) return;
      clear(checkTimer); checkTimer = undefined;
      pendingCheck = undefined;
      if (result.status === 401) finish("denied");
      else if (result.status === 200) open();
      else if ([408, 425, 429, 500, 502, 503, 504].includes(result.status)) retry();
      else finish("error");
    } catch {
      if (disposed || current !== sequence || controller.signal.aborted || expired()) return;
      clear(checkTimer); checkTimer = undefined;
      pendingCheck = undefined;
      retry();
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start() {
      if (started || disposed) return;
      started = true;
      wasHidden = !visible();
      if (available()) open();
      else { beginOutage(); publish("paused"); }
    },
    /** A workbench-wide authorization failure is terminal until explicit browser reauthorization. */
    deny() { if (!disposed) finish("denied"); },
    /** Records physical loss immediately while the native owner finishes canceling its generation. */
    interrupted() {
      if (!started || disposed || terminal.has(snapshot.status)) return;
      beginOutage();
      publish(available() ? "connecting" : "paused");
    },
    resume() {
      if (!started || disposed) return;
      // Focus and online events can arrive alongside visibilitychange. Consume each return once.
      if (!visible()) wasHidden = true;
      const ready = available();
      const returned = ready && wasHidden;
      if (ready) wasHidden = false;
      if (snapshot.status === "connected") return;
      if (returned && (snapshot.status === "paused" || snapshot.status === "exhausted")) {
        resetWindow();
        beginOutage();
        publish("connecting", 0);
        void attempt();
        return;
      }
      if (terminal.has(snapshot.status) || expired()) return;
      if (!ready) { cancelAttempt(false); beginOutage(); publish("paused"); }
      else if (snapshot.status === "paused") void attempt();
    },
    /** Releases one Gateway owner without destroying subscribers needed by its replacement. */
    stop() {
      cancelAttempt();
      resetWindow();
      started = false;
      publish(undefined, 0);
    },
    dispose() {
      disposed = true;
      cancelAttempt();
      clear(deadlineTimer); deadlineTimer = undefined;
      listeners.clear();
    },
  };
}
