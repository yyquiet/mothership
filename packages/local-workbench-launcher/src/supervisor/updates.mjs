import { runtimeDiagnostic } from "../diagnostics.mjs";
import { join } from "node:path";
import { readRecord, writePrivate } from "../instance/storage.mjs";

const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function reject(code) {
  throw Object.assign(new Error(code), { code });
}

/** Adapts the shared Bootstrap transaction to one local binding and its pinned release key. */
export function localUpdates({ createRuntimeUpdate, path, instanceId, base, store, prepare, changed = () => {} }) {
  const initial = base.release;
  const selection = join(path, "selection.json");
  let highest = initial.sequence;
  let highDigest = initial.sha256;
  let prepared;
  let started = false;
  let closed = false;
  const pending = new Set();
  async function track(task) {
    pending.add(task);
    try { return await task; }
    finally { pending.delete(task); }
  }
  const outdated = release => release && (release.sequence < highest ||
    release.sequence === highest && release.sha256 !== highDigest);
  const checkRelease = release => {
    if (!release || !digest(release.sha256) || !Number.isSafeInteger(release.sequence) || release.sequence < 1 ||
        !Number.isSafeInteger(release.bytes) || release.bytes < 1) reject("INTEGRITY_FAILED");
    if (release.bootstrapApi !== initial.bootstrapApi || release.baseSha256 !== initial.baseSha256 ||
        release.dshVersion !== initial.dshVersion || release.keyId !== initial.keyId) reject("INCOMPATIBLE_BASE");
    return release;
  };

  const installer = async (method, value) => {
    switch (method) {
      case "read": {
        const record = await readRecord(selection);
        if (!record) {
          await store.seed();
          const state = { selectedSha256: initial.sha256, previousSha256: null, operation: null, history: [] };
          await writePrivate(selection, { format: 1, state, highest, highDigest });
          return state;
        }
        if (record.format !== 1 || !Number.isSafeInteger(record.highest) || record.highest < 1 || !digest(record.highDigest) ||
            !digest(record.state?.selectedSha256) || !Array.isArray(record.state.history) ||
            record.state.previousSha256 !== null && !digest(record.state.previousSha256)) reject("INTEGRITY_FAILED");
        // The resume command fetches today's launcher, but the member may have declined its runtime.
        highest = record.highest;
        highDigest = record.highDigest;
        return record.state;
      }
      case "save": {
        const committing = prepared && value.selectedSha256 === prepared.sha256 && value.operation?.phase === "ready";
        const record = { format: 1, state: value, highest: committing ? prepared.sequence : highest,
          highDigest: committing ? prepared.sha256 : highDigest };
        await writePrivate(selection, record);
        highest = record.highest;
        highDigest = record.highDigest;
        break;
      }
      case "local": return store.local(value);
      case "prepare": {
        // A retry after a failed read may have just recovered a newer sequence.
        if (outdated(value)) reject("RELEASE_CHANGED");
        const staged = await store.prepare(value);
        prepared = staged.release;
        return staged;
      }
      case "cleanup":
        prepared = undefined;
        return store.cleanup(value, update.serving()?.directory);
      default: reject("INTEGRITY_FAILED");
    }
  };
  const update = createRuntimeUpdate({
    instanceId, installer, bootstrapApi: initial.bootstrapApi, dshVersion: initial.dshVersion, checkRelease,
  }, { prepare: (_digest, stage) => prepare(stage), report: changed });

  const state = () => update.serving() ? "ready" : !started || update.active() ? "starting" : "failed";
  function observe() {
    changed();
    void update.idle().then(changed);
  }
  function restart() {
    if (!started || closed || !update.restart()) return false;
    observe();
    return true;
  }

  async function command(action, body) {
    if (action === "diagnostic") return { status: 200, body: { dsh: state(), runtimeUpdate: {
      ...update.status(), keyId: initial.keyId, baseSha256: initial.baseSha256,
      highestSequence: highest, highestSha256: highDigest,
    } } };
    if (!started || closed) return { status: 409, body: { code: "BUSY" } };
    if (action === "restart") return restart() ? { status: 202, body: {} } : { status: 409, body: { code: "BUSY" } };
    if (action !== "update") return { status: 400, body: { code: "INVALID_REQUEST" } };
    // A rollback may run older code, but it cannot authorize a remote downgrade.
    if (outdated(body?.release)) return { status: 409, body: { code: "RELEASE_CHANGED" } };
    const response = await track(update.apply(body));
    if (response.status === 202) observe();
    return response;
  }

  return {
    signed: true, state, command, idle: update.idle,
    diagnostic: () => runtimeDiagnostic(update.status(), state()),
    target: () => closed ? undefined : update.serving()?.target(),
    cancel: id => update.serving()?.cancel(id), reset: () => update.serving()?.reset(),
    async start() { await track(update.boot()); started = true; changed(); },
    async restart() {
      if (!restart()) throw new Error("Runtime busy");
      await update.idle();
      if (!update.serving()) throw new Error("Runtime failed");
    },
    open: channel => update.serving()?.open(channel),
    async stop() {
      closed = true;
      // Supervisor cancellation has already aborted downloads and worker startup. Drain any
      // outstanding receipt or selection write before releasing the instance lock.
      await Promise.allSettled(pending);
      await update.idle();
      await update.close();
    },
  };
}
