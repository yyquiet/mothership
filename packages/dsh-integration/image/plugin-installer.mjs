import { randomUUID } from "node:crypto";
import { archiveLimit, validDigest, validId } from "./plugin-ledger.mjs";

const locks = new Set();
const processId = randomUUID();
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const live = (pkg) => pkg?.rows?.some((row) => row.fiberPhase === "active") ?? false;
const warn = (value) =>
  typeof value === "string" &&
  /^[\w@.:/# -]{1,140}$/.test(value) &&
  !/(?:secret|token|bearer|passw|cookie|key|\/data\/|https?:)/i.test(value)
    ? value
    : "native-warning";

/** Native output may include pnpm logs, raw paths and URLs. Retain only the public application outcome. */
function nativeResult(raw) {
  if (!["applied", "restart-required", "overridden", "failed", "cancelled"].includes(raw?.application))
    fail("outcome-unknown");
  return {
    application: raw.application,
    warnings: (raw.warnings ?? []).slice(0, 32).map(warn),
    ...(raw.restartReason && { restartReason: warn(raw.restartReason) }),
    ...(raw.error && { error: warn(raw.error.code) }),
  };
}

async function bytesOf(response, size) {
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
      const { done, value } = await reader.read();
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
    native: row.native,
    reason: row.reason,
  };
}

/** Serializes managed mutations of a native profile and journals every side effect before calling the manager. */
export function createInstaller({ ledger, manager, runtime, fingerprint = async () => null }) {
  const external = new Set();
  let nativeGeneration = 0,
    startGeneration;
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
          if (row.active?.packageName === event.target) await ledger.retire(row.active.archiveId);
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
    const pkg = (await manager.listBundles()).find((p) => p.name === name);
    if (!pkg?.rows?.some((row) => row.entryId)) return pkg;
    const entries = await manager.listPlugins();
    return {
      ...pkg,
      rows: pkg.rows.map((row) => ({
        ...row,
        fiberPhase: entries.find((entry) => entry.entryId === row.entryId && entry.moduleName === row.moduleName)
          ?.fiberPhase,
      })),
    };
  }
  async function owned(pkg, bundle) {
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
    return (
      !(await ledger.retired(bundle.archiveId)) &&
      (!bundle.identity || bundle.identity === (await fingerprint(pkg.name)))
    );
  }
  async function scope() {
    const { workspaceId } = await runtime.context();
    if (!validId(workspaceId)) fail("identity-unavailable");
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
    row.phase = phase;
    row.generation++;
    await ledger.save(row);
  }
  async function report(row) {
    const { resourceId, versionId, userEnabled, observed, policy, generation, operationId } = output(row);
    try {
      await runtime.receipt({ resourceId, versionId, userEnabled, observed, policy, generation, operationId });
    } catch {
      fail("receipt-pending");
    }
  }
  async function authorize(row, bundle, current = false) {
    const generation = row.generation;
    const exact = await runtime.exact(row.resourceId, bundle.versionId);
    if (
      exact?.resourceId !== row.resourceId ||
      exact?.versionId !== bundle.versionId ||
      (current && !exact.current) ||
      exact?.definition?.sha256 !== bundle.sha256
    )
      fail("version-unavailable");
    if ((await scope()) !== row.workspaceId || (await ledger.get(row.resourceId))?.generation !== generation)
      fail("stale-operation");
    return exact.definition;
  }
  async function observe(row, pkg) {
    if (!(await owned(pkg, row.active))) {
      row.observed = pkg ? "unknown" : "missing";
      row.running = false;
      return;
    }
    row.running = live(pkg);
    if (row.observed === "restart-required" && row.process === processId) return;
    if (pkg.error || pkg.rows?.some((row) => row.fiberPhase === "failed")) {
      row.observed = "failed";
      return;
    }
    row.observed = pkg.enabled
      ? row.running || (!pkg.rows?.length && row.appliedArchive === row.active.archiveId)
        ? "running"
        : "unknown"
      : row.running
        ? "unknown"
        : "disabled";
  }
  async function change(row, phase, invoke) {
    await save(row, phase);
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
      row.process = processId;
      row.observed = "restart-required";
      await save(row, phase);
      return false;
    }
    if (row.native.application !== "applied") fail("native-failed");
    return true;
  }
  async function stage(row, bundle) {
    const path = await ledger.verify(bundle);
    let pkg = await getPackage(bundle.packageName);
    if (pkg && !(await owned(pkg, bundle))) fail("personal-conflict");
    if (!pkg) {
      const applied = await change(row, "installing", () =>
        manager.installBundle(path, {
          enabled: false,
          expected: { name: bundle.packageName, version: bundle.packageVersion },
        }),
      );
      pkg = await getPackage(bundle.packageName);
      if (!(await owned(pkg, { ...bundle, identity: null }))) fail("outcome-unknown");
      bundle.identity = await fingerprint(pkg.name);
      row.active = bundle;
      if (!applied) {
        row.running = live(pkg);
        return false;
      }
    } else {
      bundle.identity ??= await fingerprint(pkg.name);
      row.active = bundle;
    }
    await save(row, "staged");
    return true;
  }
  async function select(row, bundle, enabled, requireCurrent = false) {
    let pkg = await getPackage(bundle.packageName);
    if (!(await owned(pkg, bundle))) fail("personal-conflict");
    if (enabled) {
      await authorize(row, bundle, requireCurrent);
      row.policy = "allowed";
    }
    if (pkg.enabled !== enabled) {
      const applied = await change(row, enabled ? "activating" : "disabling", () =>
        manager.setBundleEnabled(bundle.packageName, enabled),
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
    return change(row, "removing", () => manager.removeBundle(bundle.packageName));
  }
  async function complete(row, phase, reason = null) {
    row.reason = reason;
    await save(row, phase);
    await report(row);
    return output(row);
  }
  /** Restore from the retained exact archive only while both its source and authorization are still proven. */
  async function restore(row) {
    const old = row.previous;
    await authorize(row, old);
    await ledger.verify(old);
    const pkg = await getPackage(old.packageName);
    if (pkg && !(await owned(pkg, old))) {
      if (!(await owned(pkg, row.target))) fail("personal-conflict");
      if (!(await remove(row, row.target))) fail("restart-required");
    }
    await authorize(row, old);
    if (!(await stage(row, old)) || !(await select(row, old, row.userEnabled))) fail("restart-required");
    row.recovering = false;
    await complete(row, "restored", "restored");
  }
  async function execute(input, mode) {
    if (
      !validId(input?.operationId) ||
      !validId(input?.resourceId) ||
      !validId(input?.versionId) ||
      (mode === "install" ? !validDigest(input.sha256) : typeof input.enabled !== "boolean")
    )
      fail("invalid-request");
    if (locks.has(ledger.home) || external.size) fail("busy");
    locks.add(ledger.home);
    startGeneration = nativeGeneration;
    try {
      const workspaceId = await scope();
      let row = await load(input.resourceId, workspaceId);
      const previousOp = row?.operationId === input.operationId;
      const signature = JSON.stringify([mode, input.versionId, mode === "install" ? input.sha256 : input.enabled]);
      if (previousOp && row.signature !== signature) fail("operation-conflict");
      if (
        previousOp &&
        (["done", "restored"].includes(row.phase) || (row.phase === "waiting-restart" && row.process === processId))
      ) {
        await report(row);
        if (row.phase === "restored") fail("restored");
        return output(row);
      }
      if (!row) {
        if (mode !== "install") fail("not-managed");
        row = {
          id: randomUUID(),
          resourceId: input.resourceId,
          workspaceId,
          generation: 0,
          userEnabled: true,
          policy: "unknown",
          observed: "missing",
          running: false,
          active: null,
        };
      }
      if (!previousOp) {
        if (row.operationId && !["done", "restored", "failed", "waiting-restart"].includes(row.phase)) {
          // A lost response is reconciled against its original target before accepting an unrelated mutation.
          if (row.signature !== signature) fail("reconcile-required");
        }
        const pkg = row.active && (await getPackage(row.active.packageName));
        if (pkg && !(await owned(pkg, row.active))) fail("personal-conflict");
        if (
          pkg &&
          ["done", "restored"].includes(row.phase) &&
          row.policy === "allowed" &&
          row.observed !== "restart-required"
        )
          row.userEnabled = pkg.enabled;
        if (row.observed === "restart-required" && row.process === processId) fail("restart-required");
        if (row.signature !== signature || ["done", "restored"].includes(row.phase)) {
          row.recovering = false;
          row.previous = pkg ? row.active : null;
          row.target = null;
        }
        row.operationId = input.operationId;
        row.signature = signature;
        row.reason = null;
        await save(row, "checking");
      }
      try {
        if (row.recovering) {
          await restore(row);
          fail("restored");
        }
        if (mode === "toggle") {
          if (row.active?.versionId !== input.versionId) fail("not-managed");
          row.userEnabled = input.enabled;
          const applied = await select(row, row.active, input.enabled);
          return complete(row, applied ? "done" : "waiting-restart");
        }
        const spec = { versionId: input.versionId, sha256: input.sha256 };
        const definition = await authorize(row, spec, true);
        row.policy = "allowed";
        if (!namePattern.test(definition.packageName) || typeof definition.packageVersion !== "string")
          fail("version-unavailable");
        const pkg = await getPackage(definition.packageName);
        if (pkg && !(await owned(pkg, row.active)) && !(await owned(pkg, row.target))) fail("personal-conflict");
        if (row.active?.versionId === input.versionId && (await owned(pkg, row.active)) && !row.target) {
          await observe(row, pkg);
          return complete(row, "done");
        }
        if (!row.target) {
          await save(row, "downloading");
          const bytes = await bytesOf(await runtime.download(row.resourceId, input.versionId), definition.size);
          row.target = {
            ...spec,
            packageName: definition.packageName,
            packageVersion: definition.packageVersion,
            size: definition.size,
            archiveId: await ledger.archive(bytes, spec.sha256),
          };
          await save(row, "prepared");
        }
        if (row.previous && pkg && (await owned(pkg, row.previous)) && !(await owned(pkg, row.target))) {
          await ledger.verify(row.previous);
          await ledger.verify(row.target);
          await authorize(row, row.target, true);
          if (!(await remove(row, row.previous))) return complete(row, "waiting-restart");
        }
        if (!(await stage(row, row.target))) return complete(row, "waiting-restart");
        if (!(await select(row, row.target, row.userEnabled, true))) return complete(row, "waiting-restart");
        const old = row.previous;
        row.previous = null;
        row.target = null;
        const result = await complete(row, "done");
        if (old && old.archiveId !== row.active.archiveId) await ledger.discard(old.archiveId);
        return result;
      } catch (error) {
        if (["restored", "receipt-pending", "stale-operation"].includes(error.code)) throw error;
        if (error.code === "outcome-unknown") {
          row.observed = "unknown";
          await complete(row, "uncertain", "outcome-unknown");
          throw error;
        }
        if (row.previous && row.target && ["installing", "staged", "activating", "removing"].includes(row.phase)) {
          try {
            row.recovering = true;
            await save(row, "restoring");
            await restore(row);
          } catch (recovery) {
            if (["receipt-pending", "stale-operation"].includes(recovery.code)) throw recovery;
            if (recovery.code === "outcome-unknown") {
              row.observed = "unknown";
              await complete(row, "uncertain", "outcome-unknown");
              throw recovery;
            }
            if (recovery.code !== "restart-required") row.observed = "failed";
            await complete(row, "failed", "restore-failed");
            fail("restore-failed");
          }
          fail("restored");
        }
        if (error.status === 404 || error.code === "version-unavailable") row.policy = "denied";
        if (row.active) await observe(row, await getPackage(row.active.packageName));
        await complete(row, "failed", error.code ?? "version-unavailable");
        throw error;
      }
    } finally {
      locks.delete(ledger.home);
    }
  }
  return {
    nativeOperation,
    install: (input) => execute(input, "install"),
    setEnabled: (input) => execute(input, "toggle"),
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
          row.observed !== "restart-required"
        )
          row.userEnabled = pkg.enabled;
        return output(row);
      }
      return null;
    },
  };
}
