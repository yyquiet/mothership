import { installReasons, reasonKey } from "./plugins/failures.mjs";
import { policyForReply, policyRequests } from "./plugin-policy.mjs";
import { isPluginUpgrade } from "@mothership/plugins/version";
import { randomUUID } from "node:crypto";
import { archiveLimit, validDigest, validId } from "./plugin-ledger.mjs";

// The lock is shared by all adapters for this native profile, including a remounted Host.
const locks = new Map();
const lock = home => locks.set(home, Promise.withResolvers());
function unlock(home) {
  const held = locks.get(home);
  locks.delete(home);
  held.resolve();
}
async function lockForPolicy(home, signal) {
  while (locks.has(home) && !signal?.aborted) await locks.get(home).promise;
  if (signal?.aborted) return false;
  lock(home);
  return true;
}
const processId = (globalThis[Symbol.for("mothership.pluginInstaller.boot")] ??= randomUUID());
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const publicReason = code => reasonKey(installReasons, code) ? code : "operation-failed";
const terminalInstall = (row) =>
  row?.phase === "restored" || (row?.phase === "failed" && row.reason !== "runtime-unavailable");
const live = (pkg) => pkg?.rows?.some((row) => row.fiberPhase === "active") ?? false;
const restartReasons = new Set(["no-hmr", "package-moved", "host-module", "unmanaged-plugin", "module-comparison"]);
const managementErrors = new Set([
  "management-required", "unaddressable", "unknown-plugin", "invalid-spec", "already-installed",
  "ambiguous-install", "not-bundle", "not-removable", "stop-profile", "bundle-in-use", "stale-approval",
  "incompatible-version", "unsupported-platform", "unexpected-package", "operation-error",
]);

/** Native output may include pnpm logs, raw paths and URLs. Retain only the public application outcome. */
const nativeApplications = new Set(["applied", "restart-required", "overridden", "failed", "cancelled"]);
function nativeResult(raw) {
  if (!nativeApplications.has(raw?.application))
    fail("outcome-unknown");
  return publicNativeResult(raw);
}

// Reapply the same projection to older ledger rows before returning them to the browser.
function publicNativeResult(raw) {
  const code = typeof raw.error === "string" ? raw.error : raw.error?.code;
  return {
    application: raw.application,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 32).map(value => value === "existing-row" ? value : "native-warning") : [],
    ...(raw.restartReason && { restartReason: restartReasons.has(raw.restartReason) ? raw.restartReason : "native-warning" }),
    ...(raw.error && { error: managementErrors.has(code) ? code : "operation-error" }),
  };
}

export async function bytesOf(response, size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > archiveLimit || !response.ok || !response.body)
    fail("archive-integrity");
  const header = response.headers.get("content-length");
  if (header !== null && Number(header) !== size) {
    await response.body.cancel();
    fail("archive-integrity");
  }
  const bytes = Buffer.alloc(size),
    reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await readRuntime(() => reader.read());
      if (done) break;
      if (offset + value.length > size) fail("archive-integrity");
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== size) fail("archive-integrity");
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** A transient read failure can be retried without deciding policy or accepting unverified bytes. */
async function readRuntime(read) {
  try {
    return await read();
  } catch (error) {
    const status = error?.status;
    if (status === undefined || status === 408 || status === 429 || status >= 500)
      throw Object.assign(Error("runtime-unavailable"), { code: "runtime-unavailable", status: status ?? 503 });
    throw error;
  }
}

const maxEnableEpoch = 2147483647;
const validEnableEpoch = (epoch) => Number.isInteger(epoch) && epoch >= 0 && epoch <= maxEnableEpoch;

/** Legacy held installations need a fresh projection before a new enable can be accepted. */
function enableEpoch(row) {
  return row?.enableEpoch === undefined ? (row?.manualEnableRequired ? 1 : 0) : row.enableEpoch;
}

/** Invalidate all earlier enable requests once per revocation, even when a previous hold never cleared. */
function holdDisabled(row, previousPolicy) {
  const current = enableEpoch(row);
  if (previousPolicy !== "denied" || !row.manualEnableRequired) {
    // Exhaustion must keep the installation closed rather than wrap and reuse an old epoch.
    row.enableEpoch = validEnableEpoch(current) && current < maxEnableEpoch ? current + 1 : null;
    row.holdAfterOperationId = row.operationId;
  } else row.enableEpoch = current;
  row.manualEnableRequired = true;
}

function archives(row) {
  return [row?.active, row?.target, row?.previous].filter(Boolean);
}

// The first checkpoint predates the download. Read the same saved intent as resume, never infer it from inventory.
function pendingInstallAction(row) {
  if (row.recovering || row.phase === "waiting-restart" || row.observed === "restart-required") return;
  try {
    const [mode] = JSON.parse(row.signature);
    if (mode === "install") return row.previous ? "update" : "install";
  } catch {
    // An unreadable intent must not hide the other observations or offer a new install.
  }
}

function output(row) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    resourceId: row.resourceId,
    versionId: row.active?.versionId ?? null,
    generation: row.generation,
    operationId: row.operationId,
    userEnabled: row.userEnabled,
    observed: row.observed,
    policy: row.policy,
    phase: row.phase,
    running: row.running,
    manualEnableRequired: row.manualEnableRequired === true,
    enableEpoch: enableEpoch(row),
    recovering: row.recovering === true,
    native: nativeApplications.has(row.native?.application) ? publicNativeResult(row.native) : undefined,
    reason: row.reason && publicReason(row.reason),
  };
}

/** Serializes managed mutations of a native profile and journals every side effect before calling the manager. */
export function createInstaller({ ledger, manager, runtime, fingerprint, bootId = processId }) {
  const external = new Set(),
    reported = new Map(),
    deliveredAt = new Map(),
    queuedReports = new Map(),
    sendingReports = new Map();
  let requestGeneration = 0,
    reservedGeneration = 0;
  let nativeGeneration = 0,
    startGeneration;
  const nativeInstances = new Map();
  /** An opaque per-link token invalidates a cached managed observation after native reinstallation. */
  async function nativeIdentity(pkg) {
    if (!pkg?.installed) return null;
    try {
      const identity = await fingerprint(pkg.name);
      const previous = nativeInstances.get(pkg.name);
      if (previous?.source === pkg.source && previous.identity === identity) return previous.token;
      const token = randomUUID();
      nativeInstances.set(pkg.name, { source: pkg.source, identity, token });
      return token;
    } catch { return null; }
  }
  /** Native entry IDs can be shared by multiple enabled roots; a disabled root does not own their live state. */
  function runningVia(pkg, bundles, entries) {
    if (pkg.enabled) return [];
    const active = (pkg.rows ?? []).filter(row => entries.some(entry => entry.entryId === row.entryId && entry.moduleName === row.moduleName && entry.fiberPhase === "active"));
    return bundles.filter(other => other.name !== pkg.name && other.installed === true && other.enabled && namePattern.test(other.name) &&
      other.rows?.some(row => active.some(entry => entry.entryId === row.entryId && entry.moduleName === row.moduleName))).map(other => other.name);
  }
  /** External invocations announce starts before their lock wait. Retire a removed instance across restarts. */
  async function nativeOperation(event) {
    if (event.phase === "started") {
      nativeGeneration++;
      external.add(event.id);
      return;
    }
    try {
      if (event.reason === "remove" && event.phase === "settled" && event.application === "applied") {
        for (const row of await ledger.list()) {
          // Installation may have taken effect even when its receipt was lost before target became active.
          const affected = archives(row).filter((bundle) => bundle.packageName === event.target);
          for (const id of new Set(affected.map((bundle) => bundle.archiveId))) await ledger.retire(id);
        }
      }
    } finally {
      external.delete(event.id);
    }
  }
  const fenced = () => {
    if (external.size || startGeneration !== nativeGeneration) fail("outcome-unknown");
  };
  async function getPackage(name) {
    const bundles = await manager.listBundles();
    const pkg = bundles.find((p) => p.name === name);
    if (!pkg?.rows?.some((row) => row.entryId)) return pkg;
    const entries = await manager.listPlugins();
    return {
      ...pkg,
      runningVia: runningVia(pkg, bundles, entries),
      rows: pkg.rows.map((row) => ({
        ...row,
        fiberPhase: entries.find((entry) => entry.entryId === row.entryId && entry.moduleName === row.moduleName)
          ?.fiberPhase,
      })),
    };
  }
  async function sourceMatches(pkg, bundle) {
    if (
      !pkg ||
      !bundle ||
      !pkg.installed ||
      pkg.availability !== "profile" ||
      pkg.name !== bundle.packageName ||
      pkg.version !== bundle.packageVersion ||
      pkg.source !== "file:" + ledger.source(bundle.archiveId)
    )
      return false;
    return !(await ledger.retired(bundle.archiveId));
  }
  async function owned(pkg, bundle) {
    if (!(await sourceMatches(pkg, bundle))) return false;
    if (!bundle.identity) fail("outcome-unknown");
    return bundle.identity === (await fingerprint(pkg.name));
  }
  /** The browser can confirm a changed link, never supply the fingerprint or select a different archive. */
  async function confirmedLink(pkg, bundle, token) {
    if (!bundle?.identity || !(await sourceMatches(pkg, bundle)) || (await nativeIdentity(pkg)) !== token)
      fail("local-changed");
    const instance = nativeInstances.get(pkg.name);
    if (instance?.token !== token) fail("local-changed");
    return instance.identity;
  }
  async function scope() {
    const { workspaceId, instanceId } = await readRuntime(() => runtime.context());
    if ((runtime.instanceId && instanceId !== runtime.instanceId) || !validId(workspaceId))
      fail("identity-unavailable");
    return workspaceId;
  }
  async function load(id, workspaceId) {
    const row = await ledger.get(id);
    if (row && row.workspaceId !== workspaceId) fail("identity-mismatch");
    return row;
  }
  async function save(row, phase = row.phase) {
    const current = await ledger.get(row.resourceId);
    if ((current?.generation ?? 0) !== row.generation || (current && current.id !== row.id)) fail("stale-operation");
    const retained = new Set(archives(row).map((bundle) => bundle.archiveId));
    const detached = archives(current)
      .map((bundle) => bundle.archiveId)
      .filter((id) => !retained.has(id));
    row.discard = [...new Set([...(row.discard ?? []), ...detached])].filter((id) => !retained.has(id));
    row.phase = phase;
    row.generation++;
    await ledger.save(row);
    if (row.discard.length) await releaseDetached(row);
  }

  /** Keep recovery material and any native dependency source. Failed cleanup is retried from the durable record. */
  async function releaseDetached(row) {
    try {
      const nativeSources = new Set((await manager.listBundles()).map((pkg) => pkg.source));
      const referenced = new Set((await ledger.list()).flatMap(archives).map((bundle) => bundle.archiveId));
      for (const id of [...row.discard]) {
        if (referenced.has(id) || nativeSources.has("file:" + ledger.source(id))) continue;
        await ledger.discard(id);
        row.discard = row.discard.filter((pending) => pending !== id);
      }
    } catch {
      // The on-disk discard list survives transient filesystem or native inventory failures.
    }
  }
  async function report(row, signal) {
    const { resourceId, versionId, userEnabled, observed, policy, generation, operationId } = output(row);
    try {
      const body = { resourceId, versionId, userEnabled, observed, policy, generation, operationId };
      const ack = await runtime.receipt(body, signal);
      if (
        ack?.workspaceId !== row.workspaceId ||
        ack.source !== "workspace-report" ||
        Object.keys(body).some((key) => ack[key] !== body[key])
      )
        fail("receipt-pending");
      if ((reported.get(row.id) ?? 0) <= generation) {
        reported.set(row.id, generation);
        deliveredAt.set(row.id, performance.now());
      }
    } catch {
      fail("receipt-pending");
    }
  }
  /** Recheck an asynchronously queued observation against its workspace and latest persisted generation. */
  async function sendObservation(row, signal) {
    if (signal?.aborted || (await scope()) !== row.workspaceId) return;
    const current = await ledger.get(row.resourceId);
    if (
      !signal?.aborted &&
      current?.id === row.id &&
      current.workspaceId === row.workspaceId &&
      current.generation === row.generation
    )
      await report(row, signal);
  }

  const due = (row) =>
    reported.get(row.id) !== row.generation || performance.now() - (deliveredAt.get(row.id) ?? 0) >= 60000;

  /** Bound network concurrency; another poll rediscovers failed receipts from the durable ledger. */
  function drainReports() {
    for (const [id, { row, signal }] of queuedReports) {
      if (sendingReports.size >= 2) break;
      if (sendingReports.has(id)) continue;
      queuedReports.delete(id);
      if (signal?.aborted || (reported.get(id) ?? 0) > row.generation || !due(row)) continue;
      sendingReports.set(id, row.generation);
      void sendObservation(row, signal)
        .catch(() => {})
        .finally(() => {
          sendingReports.delete(id);
          drainReports();
        });
    }
  }
  async function authorize(row, bundle, current = false) {
    const generation = row.generation;
    let exact;
    try {
      exact = await readRuntime(() => runtime.exact(row.resourceId, bundle.versionId));
    } catch (error) {
      if (error.status === 404 && error.code === "version-unavailable" && row.active?.versionId === bundle.versionId) {
        holdDisabled(row, row.policy);
        row.policy = "denied";
      }
      throw error;
    }
    if (
      exact?.resourceId !== row.resourceId ||
      exact?.versionId !== bundle.versionId ||
      (current && !exact.current) ||
      exact?.definition?.sha256 !== bundle.sha256
    )
      fail("version-unavailable");
    if ((await scope()) !== row.workspaceId || (await ledger.get(row.resourceId))?.generation !== generation)
      fail("stale-operation");
    bundle.policy = "allowed";
    if (row.active?.versionId === bundle.versionId) row.policy = "allowed";
    return exact.definition;
  }
  /** Ownership is independent of whether the installed code currently runs. */
  async function observe(row, pkg) {
    if (!(await owned(pkg, row.active))) {
      row.observed = pkg ? "unknown" : "missing";
      row.running = false;
      return false;
    }
    row.running = live(pkg);
    if (row.observed === "restart-required" && row.process === bootId) return true;
    if (pkg.error || pkg.rows?.some((row) => row.fiberPhase === "failed")) {
      row.observed = "failed";
      return true;
    }
    row.observed = pkg.enabled
      ? row.running || (!pkg.rows?.length && row.appliedArchive === row.active.archiveId)
        ? "running"
        : "unknown"
      : row.running
        ? "unknown"
        : "disabled";
    return true;
  }
  async function change(row, phase, invoke, policySync = false) {
    // Background enforcement has its own checkpoint and must preserve a member's resumable operation.
    const checkpoint = policySync ? row.phase : phase;
    await save(row, checkpoint);
    let raw;
    fenced();
    try {
      raw = await invoke();
    } catch {
      fail("outcome-unknown");
    }
    fenced();
    row.native = nativeResult(raw);
    row.history = [...(row.history ?? []), { phase, ...row.native }].slice(-12);
    if (row.native.application === "restart-required") {
      row.process = bootId;
      row.observed = "restart-required";
      await save(row, checkpoint);
      return false;
    }
    if (row.native.application !== "applied") fail("native-failed");
    return true;
  }
  async function stage(row, bundle) {
    if (await ledger.retired(bundle.archiveId)) fail("personal-conflict");
    const path = await ledger.verify(bundle);
    let pkg = await getPackage(bundle.packageName);
    if (pkg && !(await owned(pkg, bundle))) fail("personal-conflict");
    if (!pkg) {
      let applied;
      try {
        applied = await change(row, "installing", () =>
          manager.installBundle(path, {
            enabled: false,
            expected: { name: bundle.packageName, version: bundle.packageVersion },
          }),
        );
      } catch (error) {
        if (error.code === "outcome-unknown" && !external.size && startGeneration === nativeGeneration) {
          // A lost reply still permits collecting local evidence before this Host releases its managed lock.
          try {
            const found = await getPackage(bundle.packageName);
            if (await sourceMatches(found, bundle)) {
              const identity = await fingerprint(found.name);
              fenced();
              bundle.identity = identity;
            }
          } catch {
            // Missing ownership evidence keeps this installation uncertain on retry.
          }
        }
        throw error;
      }
      pkg = await getPackage(bundle.packageName);
      if (!(await sourceMatches(pkg, bundle))) fail("outcome-unknown");
      const identity = await fingerprint(pkg.name);
      fenced();
      bundle.identity = identity;
      row.active = bundle;
      row.policy = bundle.policy ?? "unknown";
      if (!applied) {
        row.running = live(pkg);
        return false;
      }
    } else {
      row.active = bundle;
      row.policy = bundle.policy ?? "unknown";
    }
    await save(row, "staged");
    return true;
  }
  async function select(row, bundle, enabled, requireCurrent = false, policySync = false) {
    let pkg = await getPackage(bundle.packageName);
    if (!(await owned(pkg, bundle))) fail("personal-conflict");
    if (enabled) {
      await authorize(row, bundle, requireCurrent);
      row.policy = "allowed";
    }
    if (pkg.enabled !== enabled) {
      const applied = await change(
        row,
        enabled ? "activating" : "disabling",
        () => manager.setBundleEnabled(bundle.packageName, enabled),
        policySync,
      );
      pkg = await getPackage(bundle.packageName);
      if (!(await owned(pkg, bundle))) fail("outcome-unknown");
      if (!applied) {
        row.running = live(pkg);
        return false;
      }
    }
    if (row.native?.application === "applied" && row.phase === "activating") row.appliedArchive = bundle.archiveId;
    await observe(row, pkg);
    if (row.observed === "failed") fail("native-failed");
    if (row.observed !== (enabled ? "running" : "disabled")) fail("outcome-unknown");
    return true;
  }
  async function remove(row, bundle) {
    let pkg = await getPackage(bundle.packageName);
    if (!pkg) return true;
    if (!(await owned(pkg, bundle))) fail("personal-conflict");
    if (pkg.enabled && !(await select(row, bundle, false))) return false;
    pkg = await getPackage(bundle.packageName);
    if (!(await owned(pkg, bundle)) || live(pkg)) fail("outcome-unknown");
    const applied = await change(row, "removing", () => manager.removeBundle(bundle.packageName));
    if (!applied) row.running = live(await getPackage(bundle.packageName));
    return applied;
  }
  /** Restore from the retained exact archive only while both its source and authorization are still proven. */
  async function restore(row) {
    const old = row.previous;
    await authorize(row, old);
    await ledger.verify(old);
    const pkg = await getPackage(old.packageName);
    if (pkg && !(await owned(pkg, old))) {
      if (!(await owned(pkg, row.target))) fail("personal-conflict");
      if (!(await remove(row, row.target))) return false;
    }
    await authorize(row, old);
    return (await stage(row, old)) && (await select(row, old, row.userEnabled && !row.manualEnableRequired));
  }
  async function recover(row, complete) {
    row.recovering = true;
    await save(row, "restoring");
    try {
      if (!(await restore(row))) return await complete(row, "waiting-restart", "restore-pending");
    } catch (error) {
      if (["runtime-unavailable", "receipt-pending", "stale-operation"].includes(error.code)) throw error;
      if (error.code === "outcome-unknown") {
        row.observed = "unknown";
        await complete(row, "uncertain", "outcome-unknown");
        throw error;
      }
      row.recovering = false;
      row.replacing = false;
      row.observed = "failed";
      await complete(row, "failed", "restore-failed");
      fail("restore-failed");
    }
    row.recovering = false;
    row.replacing = false;
    row.previous = null;
    row.target = null;
    await complete(row, "restored", "restored");
    fail("restored");
  }
  /** Reconcile a possibly completed destructive native step before acting on a retried candidate. */
  async function replacementDisplacedOld(row) {
    if (!row.previous || !row.target) return false;
    const pkg = await getPackage(row.previous.packageName);
    if (!pkg) return true;
    if (await owned(pkg, row.previous)) return pkg.enabled !== row.userEnabled;
    if (await owned(pkg, row.target)) return true;
    fail("personal-conflict");
  }
  async function execute(input, mode) {
    let observation;
    try {
      return await mutate(input, mode, (row) => {
        observation = row;
      });
    } catch (error) {
      if (mode === "install" && observation && observation.operationId === input.operationId && terminalInstall(observation))
        throw Object.assign(error, { terminal: true });
      throw error;
    } finally {
      if (observation) {
        const current = async () => {
          if ((await scope()) !== observation.workspaceId) fail("stale-operation");
          const latest = await ledger.get(observation.resourceId);
          if (latest?.id !== observation.id || latest.generation !== observation.generation) fail("stale-operation");
        };
        await current();
        await report(observation);
        // The server may acknowledge a superseded snapshot after another member or policy mutation.
        await current();
      }
    }
  }
  async function mutate(input, mode, acknowledge) {
    async function complete(row, phase, reason = null) {
      row.reason = reason && publicReason(reason);
      await save(row, phase);
      acknowledge(row);
      return output(row);
    }
    if (
      !validId(input?.operationId) ||
      !validId(input?.resourceId) ||
      (mode === "install" && input.reconfirmIdentity !== undefined && !validId(input.reconfirmIdentity)) ||
      (mode === "toggle" &&
        input.enableEpoch !== undefined &&
        (!input.enabled || !validEnableEpoch(input.enableEpoch))) ||
      (mode !== "resume" &&
        (!validId(input?.versionId) ||
          (mode === "install" ? !validDigest(input.sha256) : typeof input.enabled !== "boolean")))
    )
      fail("invalid-request");
    if (locks.has(ledger.home) || external.size) fail("busy");
    lock(ledger.home);
    startGeneration = nativeGeneration;
    try {
      const workspaceId = await scope();
      let row = await load(input.resourceId, workspaceId);
      const previousOp = row?.operationId === input.operationId;
      if (row?.manualEnableRequired && !previousOp && row.holdAfterOperationId === input.operationId)
        fail("stale-operation");
      if (mode === "resume") {
        if (!previousOp) fail("reconcile-required");
        const [savedMode, versionId, value, reconfirmIdentity] = JSON.parse(row.signature);
        // The original durable signature supplies the only target. A terminal failure requires a fresh decision.
        if (row.phase === "failed" && row.reason !== "runtime-unavailable") fail("reconcile-required");
        mode = savedMode;
        input = {
          ...input,
          versionId,
          ...(mode === "install" ? { sha256: value, reconfirmIdentity } : { enabled: value, enableEpoch: row.operationEnableEpoch }),
        };
      }
      const reconfirm = mode === "install" && input.reconfirmIdentity;
      const intent = [mode, input.versionId, mode === "install" ? input.sha256 : input.enabled];
      if (reconfirm) intent.push(reconfirm);
      const signature = JSON.stringify(intent);
      if (previousOp && row.signature !== signature) fail("operation-conflict");
      if (mode === "install" && previousOp && row.phase === "failed" && terminalInstall(row)) {
        acknowledge(row);
        fail(row.reason ?? "native-failed");
      }
      const enabling = mode === "toggle" && input.enabled;
      const startedEpoch = previousOp ? (row.operationEnableEpoch ?? 0) : (input.enableEpoch ?? 0);
      if (previousOp && enabling && input.enableEpoch !== undefined && input.enableEpoch !== startedEpoch)
        fail("operation-conflict");
      if (enabling && startedEpoch !== enableEpoch(row)) {
        if (!previousOp) fail("stale-operation");
        // Checking a superseded enable only observes the native result. It never grants a fresh enable intent.
        if (row.active?.versionId !== input.versionId) fail("not-managed");
        const { observed, running, phase } = row;
        await observe(row, await getPackage(row.active.packageName));
        if (row.observed === "disabled") row.phase = "done";
        if (observed !== row.observed || running !== row.running || phase !== row.phase) await save(row);
        acknowledge(row);
        return output(row);
      }
      if (enabling && row?.manualEnableRequired && row.policy !== "allowed") fail("version-unavailable");
      const interrupted =
        row?.signature === signature &&
        (row.recovering || (!!row.target && !["done", "failed", "restored"].includes(row.phase)));
      if (
        (previousOp || interrupted) &&
        (["done", "restored"].includes(row.phase) || (row.phase === "waiting-restart" && row.process === bootId))
      ) {
        if (row.discard?.length) await releaseDetached(row);
        acknowledge(row);
        if (row.phase === "restored") fail("restored");
        return output(row);
      }
      if (!row) {
        if (mode !== "install") fail("not-managed");
        row = {
          id: randomUUID(),
          resourceId: input.resourceId,
          workspaceId,
          runtimeBinding: runtime.binding,
          generation: 0,
          userEnabled: true,
          policy: "unknown",
          observed: "missing",
          running: false,
          active: null,
        };
      }
      if (row.recovering && row.signature !== signature) fail("reconcile-required");
      if (!previousOp && !interrupted) {
        if (row.operationId && !["done", "restored", "failed", "waiting-restart"].includes(row.phase)) {
          // A lost response is reconciled against its original target before accepting an unrelated mutation.
          if (row.signature !== signature) fail("reconcile-required");
        }
        const pkg = row.active && (await getPackage(row.active.packageName));
        if (reconfirm) await confirmedLink(pkg, row.active, reconfirm);
        else if (pkg && !(await owned(pkg, row.active))) fail("personal-conflict");
        if (
          pkg &&
          ["done", "restored"].includes(row.phase) &&
          row.policy === "allowed" &&
          !row.manualEnableRequired &&
          row.observed !== "restart-required"
        )
          row.userEnabled = pkg.enabled;
        if (row.observed === "restart-required" && row.process === bootId) fail("restart-required");
        if (row.signature !== signature || ["done", "restored"].includes(row.phase)) {
          row.recovering = false;
          row.replacing = false;
          row.previous = pkg ? row.active : null;
          row.target = null;
        }
        row.operationId = input.operationId;
        if (enabling) {
          row.enableEpoch = enableEpoch(row);
          row.operationEnableEpoch = startedEpoch;
        } else delete row.operationEnableEpoch;
        row.signature = signature;
        row.reason = null;
        await save(row, "checking");
      }
      if (row.recovering) return await recover(row, complete);
      let displaced = false;
      try {
        if (interrupted && (!reconfirm || row.replacing)) displaced = await replacementDisplacedOld(row);
        if (mode === "toggle") {
          if (row.active?.versionId !== input.versionId) fail("not-managed");
          if (input.enabled && row.manualEnableRequired) await authorize(row, row.active);
          row.userEnabled = input.enabled;
          const applied = await select(row, row.active, input.enabled);
          if (input.enabled) {
            row.manualEnableRequired = false;
            delete row.holdAfterOperationId;
          }
          return await complete(row, applied ? "done" : "waiting-restart");
        }
        const spec = { versionId: input.versionId, sha256: input.sha256 };
        const definition = await authorize(row, spec, true);
        if (!namePattern.test(definition.packageName) || typeof definition.packageVersion !== "string")
          fail("version-unavailable");
        const pkg = await getPackage(definition.packageName);
        // A relinked enterprise archive is eligible only for an explicitly confirmed upgrade.
        // Leave the old ownership untouched until both archives and the current grant have been checked.
        const relink = reconfirm && !row.replacing;
        if (relink) {
          await confirmedLink(pkg, row.previous, reconfirm);
          if (!isPluginUpgrade(pkg.version, definition.packageVersion)) fail("local-changed");
        } else if (pkg && !(await owned(pkg, row.active)) && !(await owned(pkg, row.target))) fail("personal-conflict");
        if (row.active?.versionId === input.versionId && (await owned(pkg, row.active)) && !row.target) {
          await observe(row, pkg);
          return await complete(row, "done");
        }
        if (!row.target) {
          await save(row, "downloading");
          const response = await readRuntime(() => runtime.download(row.resourceId, input.versionId));
          const bytes = await bytesOf(response, definition.size);
          row.target = {
            ...spec,
            packageName: definition.packageName,
            packageVersion: definition.packageVersion,
            size: definition.size,
            archiveId: await ledger.archive(bytes, spec.sha256),
          };
          await save(row, "prepared");
        }
        if (row.previous && pkg && (relink || await owned(pkg, row.previous)) && !(await owned(pkg, row.target))) {
          await ledger.verify(row.previous);
          await ledger.verify(row.target);
          await authorize(row, row.target, true);
          if (relink) {
            const current = await getPackage(row.previous.packageName);
            const identity = await confirmedLink(current, row.previous, reconfirm);
            row.previous = { ...row.previous, identity };
            row.active = row.previous;
          }
          row.replacing = true;
          if (!(await remove(row, row.previous))) return await complete(row, "waiting-restart");
        }
        if (!(await stage(row, row.target))) return await complete(row, "waiting-restart");
        if (!(await select(row, row.target, row.userEnabled && !row.manualEnableRequired, true)))
          return await complete(row, "waiting-restart");
        row.replacing = false;
        row.previous = null;
        row.target = null;
        return await complete(row, "done");
      } catch (error) {
        if (["restored", "receipt-pending", "stale-operation"].includes(error.code)) throw error;
        if (error.code === "outcome-unknown") {
          row.observed = "unknown";
          await complete(row, "uncertain", "outcome-unknown");
          throw error;
        }
        if (
          error.code !== "personal-conflict" &&
          row.previous &&
          row.target &&
          (displaced || (row.replacing && (await replacementDisplacedOld(row))))
        )
          return await recover(row, complete);
        if (error.code === "personal-conflict") {
          row.observed = "unknown";
          row.running = false;
        } else if (row.active) await observe(row, await getPackage(row.active.packageName));
        await complete(row, "failed", error.code ?? "operation-failed");
        throw error;
      }
    } finally {
      unlock(ledger.home);
    }
  }
  /** Reconcile one still-current snapshot under the same profile lock as member operations. */
  async function applyPolicy(snapshot, decision, verifiedScope, signal, boundDenial) {
    if (!(await lockForPolicy(ledger.home, signal))) return;
    startGeneration = nativeGeneration;
    try {
      if (external.size || signal?.aborted) return;
      const row = await ledger.get(snapshot.resourceId);
      if (
        row?.id !== snapshot.id ||
        row.generation !== snapshot.generation ||
        row.active?.versionId !== snapshot.active.versionId ||
        row.workspaceId !== snapshot.workspaceId
      )
        return;
      const before = JSON.stringify(row);
      if (verifiedScope || boundDenial) row.runtimeBinding = runtime.binding;
      const previousPolicy = row.policy;
      if (decision) {
        row.policy = decision.allowed ? "allowed" : "denied";
        row.active.policy = row.policy;
        if (previousPolicy !== row.policy || row.policyReason !== decision.reason || !row.policyGeneration) {
          row.policyGeneration = decision.generation;
          row.policyReason = decision.reason;
        }
      }
      const wasHeld = row.manualEnableRequired === true;
      if (row.policy === "denied") holdDisabled(row, previousPolicy);
      try {
        const pkg = await getPackage(row.active.packageName);
        fenced();
        if (signal?.aborted) return;
        const managed = await owned(pkg, row.active);
        const settled = ["done", "restored"].includes(row.phase);
        if (managed && !wasHeld && previousPolicy === "allowed" && settled && row.observed !== "restart-required")
          row.userEnabled = pkg.enabled;
        if (managed && row.manualEnableRequired && pkg.enabled) {
          try {
            await select(row, row.active, false, false, true);
          } catch {
            // The effective configuration may override a saved choice. Re-read before reporting.
            await observe(row, await getPackage(row.active.packageName));
          }
        } else await observe(row, pkg);
        fenced();
      } catch {
        row.observed = "unknown";
        row.running = false;
      }
      if (signal?.aborted) return;
      if (JSON.stringify(row) !== before) await save(row);
      if (verifiedScope && due(row)) return row;
    } finally {
      unlock(ledger.home);
    }
  }

  /** Read policy without holding the profile lock, then fence edits made while each bound group was in flight. */
  async function syncPolicy(signal) {
    const snapshots = (await ledger.list()).filter((row) => row.active?.versionId);
    if (!snapshots.length || signal?.aborted) return;
    const rejectedWorkspace = (error) =>
      error.code === "workspace-denied" &&
      validId(runtime.instanceId) &&
      error.binding?.instanceId === runtime.instanceId &&
      validId(error.binding.workspaceId)
        ? error.binding.workspaceId
        : null;
    let workspaceId, deniedWorkspace;
    try {
      workspaceId = await scope();
    } catch (error) {
      deniedWorkspace = rejectedWorkspace(error);
    }
    const boundWorkspace = workspaceId || deniedWorkspace;
    const rows = snapshots.filter((row) =>
      boundWorkspace ? row.workspaceId === boundWorkspace : runtime.binding && row.runtimeBinding === runtime.binding,
    );
    if (!rows.length || signal?.aborted) return;
    const next = Math.max(requestGeneration + 1, ...rows.map((row) => row.generation));
    if (next > reservedGeneration) {
      if (locks.has(ledger.home)) return;
      lock(ledger.home);
      try {
        const range = await ledger.reservePolicyGenerations(next);
        requestGeneration = range.first;
        reservedGeneration = range.last;
      } finally {
        unlock(ledger.home);
      }
    } else requestGeneration = next;
    const byId = new Map(rows.map((row) => [row.resourceId, row]));
    const observations = [];
    for (const request of policyRequests(rows, requestGeneration)) {
      if (signal?.aborted) break;
      let decisions;
      let denied = !!deniedWorkspace;
      if (workspaceId) {
        try {
          const reply = policyForReply(null, request, await runtime.policy(request));
          decisions = reply && new Map(reply.items.map((item) => [item.resourceId, item]));
        } catch (error) {
          // A lost instance binding during evaluation may belong to a replacement. Recheck its current owner.
          if (error.code === "workspace-denied") {
            try {
              await scope();
            } catch (failure) {
              denied = rejectedWorkspace(failure) === workspaceId;
            }
          }
        }
      }
      for (const { resourceId } of request.items) {
        const decision = denied ? { allowed: false, reason: "identity" } : decisions?.get(resourceId);
        try {
          const row = await applyPolicy(
            byId.get(resourceId),
            decision && { ...decision, generation: request.generation },
            !!workspaceId && !denied,
            signal,
            denied,
          );
          if (row) observations.push(row);
        } catch {
          // A stale generation or unavailable receipt affects only this resource; retry from a fresh snapshot.
        }
      }
    }
    // Local decisions for this round are durable before a receipt may occupy network capacity.
    for (const row of observations) {
      if (sendingReports.get(row.id) !== row.generation) queuedReports.set(row.id, { row, signal });
    }
    drainReports();
  }
  return {
    syncPolicy,
    nativeOperation,
    resume: (input) => execute(input, "resume"),
    install: (input) => execute(input, "install"),
    setEnabled: (input) => execute(input, "toggle"),
    /** Presence comes exclusively from the native profile, including personal and development installs. */
    async inventory() {
      const workspaceId = await scope();
      const [bundles, entries] = await Promise.all([manager.listBundles(), manager.listPlugins()]);
      const result = await Promise.all(bundles.filter(pkg => pkg.installed === true && namePattern.test(pkg.name)).map(async pkg => {
        const rows = (pkg.rows ?? []).map(row => entries.find(entry => entry.entryId === row.entryId && entry.moduleName === row.moduleName));
        const running = rows.some(row => row?.fiberPhase === "active");
        return {
          packageName: pkg.name,
          packageVersion: typeof pkg.version === "string" ? pkg.version : null,
          enabled: pkg.enabled === true,
          running,
          runningVia: runningVia(pkg, bundles, entries),
          nativeIdentity: await nativeIdentity(pkg),
          observed: pkg.error || rows.some(row => row?.fiberPhase === "failed") ? "failed"
            : pkg.enabled ? running ? "running" : "unknown" : running ? "unknown" : "disabled",
        };
      }));
      if ((await scope()) !== workspaceId) fail("stale-operation");
      return result;
    },
    async observations() {
      const workspaceId = await scope();
      const result = [];
      for (const row of await ledger.list()) {
        if (row.workspaceId !== workspaceId) continue;
        // A displaced previous bundle can leave no native list entry. Its ledger still owns the operation.
        const name = row.active?.packageName ?? row.target?.packageName ?? row.previous?.packageName;
        const pkg = name && await getPackage(name);
        const instance = await nativeIdentity(pkg);
        const managed = name && await observe(row, pkg);
        const reconfirm = !managed && instance && row.active?.identity && await sourceMatches(pkg, row.active);
        const latest = await ledger.get(row.resourceId);
        if (latest?.id !== row.id || latest.generation !== row.generation) fail("busy");
        const resumable = !!row.operationId &&
          (!["done", "restored", "failed"].includes(row.phase) || row.reason === "runtime-unavailable");
        result.push({
          ...output(row),
          packageName: name,
          packageVersion: row.active?.packageVersion,
          nativeEnabled: pkg?.enabled,
          nativeIdentity: instance,
          ownership: managed ? "managed" : reconfirm ? "reconfirm" : "unmatched",
          runningVia: pkg?.runningVia ?? [],
          source: "host",
          resumable,
          resumeAction: resumable ? pendingInstallAction(row) : undefined,
        });
      }
      if ((await scope()) !== workspaceId) fail("stale-operation");
      return result;
    },
    async status(resourceId, operationId) {
      const row = await load(resourceId, await scope());
      return row?.operationId === operationId ? output(row) : null;
    },
    async resolveManaged(name) {
      if (!namePattern.test(name)) return null;
      const workspaceId = await scope(),
        pkg = await getPackage(name);
      for (const row of await ledger.list()) {
        if (row.workspaceId !== workspaceId || !(await owned(pkg, row.active))) continue;
        await observe(row, pkg);
        if (
          ["done", "restored"].includes(row.phase) &&
          row.policy === "allowed" &&
          !row.manualEnableRequired &&
          row.observed !== "restart-required"
        )
          row.userEnabled = pkg.enabled;
        return { ...output(row), nativeEnabled: pkg.enabled, runningVia: pkg.runningVia ?? [] };
      }
      return null;
    },
  };
}
