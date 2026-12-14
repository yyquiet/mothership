const releaseDigest = /^[a-f0-9]{64}$/;
const releaseInstance = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const failures = new Set(["DOWNLOAD_FAILED", "INTEGRITY_FAILED", "START_FAILED", "RELEASE_CHANGED", "INCOMPATIBLE_BASE", "STOP_FAILED", "ROLLBACK_FAILED"]);
const digestOrEmpty = value => value === null || typeof value === "string" && releaseDigest.test(value);
const pending = operation => ["preparing", "restarting", "rollingBack"].includes(operation?.phase);
const rejected = (code, status = 409) => ({ status, body: { code, error: code } });
const errorCode = error => failures.has(error?.code) ? error.code : "START_FAILED";

/** The boot record is the single commit point. A candidate never becomes routable before that write. */
export function createRuntimeUpdate({ instanceId, dshVersion, installer, initial, checkRelease, bootstrapApi }, { prepare, report }) {
  let state = { selectedSha256: null, previousSha256: null, operation: null, history: [] };
  let current;
  let active = false;
  let pendingWork = Promise.resolve();
  let closed = false;
  let lastError = null;
  let loaded = false;

  const serving = () => current?.live() ? current : null;
  function status() {
    const { selectedSha256, operation } = state;
    return {
      api: 1, dshVersion, bootstrapApi, selectedSha256, operation,
      runningSha256: serving() ? selectedSha256 : null, lastError,
    };
  }

  async function save(next) {
    await installer("save", next);
    state = next;
  }

  function publish(runtime) {
    current = runtime;
    runtime.exited?.then(() => {
      if (current === runtime && !closed) failed(new Error("Runtime exited"));
    });
  }

  async function stopCurrent() {
    if (!current) return;
    const previous = current;
    current = undefined;
    try { await previous.stop(); }
    catch (error) { current = previous; throw error; }
  }

  async function start(candidate) {
    if (closed) throw new Error("Shutting down");
    await candidate.start();
    if (closed || !candidate.live()) throw new Error("Runtime exited");
  }

  // Offline recovery only opens an already verified directory. No fallback to a newer download.
  async function restore(digest) {
    const candidate = await prepare(digest, await installer("local", digest));
    try {
      await start(candidate);
      return candidate;
    } catch (error) {
      await candidate.stop();
      throw error;
    }
  }

  async function cleanup() {
    const keep = [state.selectedSha256, state.previousSha256].filter(Boolean);
    await installer("cleanup", keep).catch(() => report("CLEANUP_FAILED", state.operation));
  }

  function failed(error) {
    lastError = errorCode(error);
    report(lastError, state.operation);
  }

  async function boot() {
    active = true;
    try {
      Object.assign(state, await installer("read"));
      loaded = true;
      const interrupted = pending(state.operation);
      if (!state.selectedSha256 && !interrupted && !state.operation) {
        const release = checkRelease(JSON.parse(initial ?? "null"), dshVersion);
        await install(release);
        return;
      }
      if (interrupted) {
        state.operation = { ...state.operation, phase: "failed", errorCode: "INTERRUPTED" };
        // Disk pressure must not prevent offline recovery of a committed package.
        await save(state).catch(() => report("INTEGRITY_FAILED", state.operation));
      }
      if (!state.selectedSha256) return;
      try {
        publish(await restore(state.selectedSha256));
      } catch (error) {
        if (!state.previousSha256 || error.code === "STOP_FAILED") throw error;
        failed(error);
        const fallback = await restore(state.previousSha256).catch(() => {
          throw Object.assign(new Error("Cold recovery failed"), { code: "ROLLBACK_FAILED" });
        });
        const original = state;
        try {
          await save({ ...state, selectedSha256: state.previousSha256, previousSha256: null,
            operation: state.operation && { ...state.operation, phase: "rolledBack", errorCode: lastError } });
          if (!fallback.live()) {
            state = original;
            await save(original);
            throw Object.assign(new Error("Fallback exited during commit"), { code: "ROLLBACK_FAILED" });
          }
          publish(fallback);
        } catch (cause) {
          await fallback.stop();
          throw cause;
        }
      }
    } catch (error) {
      failed(error);
    } finally {
      if (loaded && state.selectedSha256) await cleanup();
      active = false;
    }
  }

  async function install(release) {
    let candidate;
    let switching = false;
    const target = release.sha256;
    const original = state.selectedSha256;
    const previous = state.previousSha256;
    const result = (phase, code = null) => state.operation && { ...state.operation, phase, errorCode: code };
    try {
      const manifest = await installer("prepare", release);
      candidate = await prepare(target, manifest);
      if (closed) throw new Error("Shutting down");
      state.operation = result("restarting");
      await stopCurrent();
      switching = true;
      await start(candidate);
      await save({ ...state, selectedSha256: target, previousSha256: original === target ? state.previousSha256 : original,
        operation: result("ready") });
      // The installer may have been syncing the directory while the child exited.
      if (!candidate.live()) {
        state.selectedSha256 = original;
        state.previousSha256 = previous;
        throw new Error("Candidate exited during commit");
      }
      publish(candidate);
      lastError = null;
    } catch (error) {
      failed(error);
      let code = lastError;
      let phase = "failed";
      try {
        await candidate?.stop();
        if (switching && original && original !== target && !closed) {
          state.operation = result("rollingBack", code);
          publish(await restore(original));
          phase = "rolledBack";
        }
      } catch (cause) {
        code = cause.code === "STOP_FAILED" ? "STOP_FAILED" : "ROLLBACK_FAILED";
        lastError = code;
        report(code, state.operation);
      }
      state.operation = result(phase, code);
      await save(state);
    }
  }

  async function run(task) {
    try {
      await task();
      await cleanup();
    } catch (error) { failed(error); }
    finally { active = false; }
  }

  function restart() {
    if (active || closed || !state.selectedSha256) return false;
    active = true;
    pendingWork = run(async () => {
      await stopCurrent();
      publish(await restore(state.selectedSha256));
      lastError = null;
    });
    return true;
  }

  async function apply(value) {
    if (!value || typeof value !== "object" || Object.keys(value).length !== 5 ||
        typeof value.requestId !== "string" || !releaseInstance.test(value.requestId) ||
        typeof value.expectedInstanceId !== "string" || !releaseInstance.test(value.expectedInstanceId) ||
        !digestOrEmpty(value.expectedRunningSha256) || !digestOrEmpty(value.expectedRecommendedSha256) ||
        value.expectedRecommendedSha256 === null)
      return rejected("INVALID_REQUEST", 400);
    if (value.expectedInstanceId !== instanceId) return rejected("INSTANCE_CHANGED");
    let release;
    try { release = checkRelease(value.release, dshVersion); }
    catch (error) { return rejected(error.code, error.code === "INCOMPATIBLE_BASE" ? 409 : 400); }
    if (release.sha256 !== value.expectedRecommendedSha256) return rejected("RELEASE_CHANGED");
    // A failed read is not an empty store. Retry the existing selection before accepting any writes.
    if (!loaded) {
      if (active || closed) return rejected("BUSY");
      await boot();
      if (!loaded) return rejected("INTEGRITY_FAILED");
    }
    const accepted = { requestId: value.requestId, targetSha256: release.sha256 };
    const receipt = { operation: state.operation, confirmed: state.confirmed };
    const prior = [receipt, ...state.history].find(item => item.operation?.requestId === value.requestId);
    if (prior) {
      if (prior.operation.targetSha256 !== release.sha256 || prior.confirmed?.running !== value.expectedRunningSha256 ||
          prior.confirmed?.bytes !== release.bytes) return rejected("STATE_CHANGED");
      return pending(prior.operation) ? { status: 202, body: accepted } : { status: 200, body: prior.operation };
    }
    if (active || closed) return rejected("BUSY");
    if (value.expectedRunningSha256 !== status().runningSha256) return rejected("STATE_CHANGED");
    active = true;
    try {
      await save({ ...state, confirmed: { running: value.expectedRunningSha256, bytes: release.bytes },
        operation: { ...accepted, phase: "preparing", errorCode: null },
        history: receipt.operation ? [receipt, ...state.history].slice(0, 32) : state.history });
    } catch (error) {
      failed(error);
      active = false;
      return rejected("INTEGRITY_FAILED");
    }
    pendingWork = run(() => install(release));
    return { status: 202, body: accepted };
  }

  return { boot, restart, apply, status, serving, active: () => active,
    idle: () => pendingWork,
    async close() { closed = true; await stopCurrent(); } };
}
