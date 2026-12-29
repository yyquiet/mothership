import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { acquireLock, readRecord, writePrivate } from "../instance/storage.mjs";
import { rememberLauncher } from "../instance/management.mjs";
import { deviceDiagnostic } from "../diagnostics.mjs";
import { platformClient } from "../transport/platform.mjs";
import { runControl } from "../transport/control.mjs";
import { createCredentialRenewal } from "./credential.mjs";
import { startDirect } from "./direct.mjs";
import { startLocalControl } from "./local-control.mjs";
import { createSupervisorRuntime } from "./runtime-process.mjs";
import { nativeCli } from "./native-cli.mjs";

const nativeDirectory = fileURLToPath(new URL("../../node_modules/@deepseek-ai/dsh/", import.meta.url));
const launcherPackage = fileURLToPath(new URL("../../package.json", import.meta.url));

/** Runs one exclusive, detachable workbench supervisor and owns its cleanup. */
export async function supervise(path, identity, root, login = false) {
  const run = join(path, "run");
  const statusFile = join(run, "control.json");
  const credentialFile = join(run, "runtime.json");
  const operationFile = join(run, "restart-receipts.json");
  const release = await acquireLock(join(run, "supervisor.lock"));
  if (!release) return;
  const cancellation = new AbortController();
  const signal = cancellation.signal;
  let status = { pid: process.pid, connected: false, dshState: "starting", revoked: false, stopping: false,
    bindingGeneration: identity.bindingGeneration, instanceId: identity.instanceId };
  const shutdown = () => {
    status = { ...status, stopping: true, connected: false };
    cancellation.abort();
  };
  let closeLocal;
  let direct;
  let dsh;
  let control;
  let renewal;
  let startup;
  let published;
  const publish = () => {
    if (status.connected && status.dshState === "ready" && !published) {
      const program = fileURLToPath(new URL("../cli.mjs", import.meta.url));
      // Do not let the foreground command return a new release before its atomic
      // record is visible to subsequent sign-in and management operations.
      status.recordingLauncher = true;
      published = rememberLauncher({ root, path, program }, identity)
        .catch(() => { published = undefined; })
        .finally(() => { delete status.recordingLauncher; });
    }
  };
  try {
    await unlink(credentialFile).catch(() => {});
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    closeLocal = await startLocalControl({ path: statusFile, stop: shutdown,
      status: () => ({ ...status, runtime: dsh?.diagnostic?.(),
        runtimeStarting: !!startup && status.dshState === "starting" && !status.stopping }),
    });
    const call = platformClient(identity.platformOrigin, fetch, signal);
    const revoked = error => {
      if (signal.aborted) return;
      const deviceError = deviceDiagnostic(error);
      status = { ...status, revoked: true, connected: false, deviceError };
      if (process.connected) process.send({ revoked: true, instanceId, bindingGeneration, deviceError }, () => {});
      shutdown();
    };
    const metadata = await readRecord(launcherPackage);
    const dshEntry = await nativeCli(nativeDirectory, metadata.dependencies["@deepseek-ai/dsh"]);
    status.launcherVersion = metadata.version;
    let notifyControl;
    let requestDirect;
    dsh = await createSupervisorRuntime({ path, identity, entry: dshEntry, signal, credentialFile,
      logs: { root, metadata },
      onStartupFailure(reason, file) { status.startupFailure = reason; status.startupLog = file; },
      changed: () => {
        if (dsh) status = { ...status, dshState: dsh.state() };
        publish();
        direct?.changed();
        notifyControl?.();
      },
    });
    // One listener per binding survives runtime swaps. A bind failure must leave relay usable.
    const { instanceId, platformOrigin, workbenchId, bindingGeneration } = identity;
    direct = await startDirect({
      identity: { instanceId, platformOrigin, workbenchId, bindingGeneration },
      request: async (action, token) => requestDirect?.(action, token) ?? { status: 503 },
      target: () => signal.aborted ? undefined : dsh.target(),
    }).catch(() => undefined);
    if (!direct) status.directUnavailable = true;
    const records = await readRecord(operationFile) ?? [];
    const restart = async (id, reply) => {
      const previous = records.find(row => row.id === id);
      if (previous) { reply(previous.result, previous.diagnosticCode); return; }
      if (dsh.state() !== "failed" || records.some(record => record.inProgress)) { reply("failed", "DSH_STATE"); return; }
      const receipt = { id, result: "accepted", inProgress: true };
      records.push(receipt);
      if (records.length > 64) records.shift();
      try {
        await writePrivate(operationFile, records.map(({ id, result, diagnosticCode }) => ({ id, result, diagnosticCode })));
      } catch (error) {
        records.splice(records.indexOf(receipt), 1);
        throw error;
      }
      reply("accepted");
      try {
        signal.throwIfAborted();
        await dsh.restart();
        receipt.result = "ready";
      } catch {
        receipt.result = "failed";
        receipt.diagnosticCode = "NATIVE_RESTART_FAILED";
      } finally { receipt.inProgress = false; }
      await writePrivate(operationFile, records.map(({ id, result, diagnosticCode }) => ({ id, result, diagnosticCode })));
      reply(receipt.result, receipt.diagnosticCode);
    };
    renewal = createCredentialRenewal({ identity, call, path: credentialFile, signal,
      revoked,
      failed(error) { status.credentialError = deviceDiagnostic(error) ?? { key: "TOKEN_RETRY" }; },
      issued() {
        delete status.credentialError;
        startup ??= dsh.start().catch(() => {});
      },
    });
    control = runControl({ WebSocket, identity, call, login, dsh, launcherVersion: metadata.version,
      failed(error) {
        status.controlError = deviceDiagnostic(error) ?? { key: "CONTROL_RETRY" };
      },
      dshVersion: metadata.dependencies["@deepseek-ai/dsh"], signal, restart, directPort: direct?.port,
      subscribe: (notify, request) => {
        notifyControl = notify;
        requestDirect = request;
        return () => {
          if (notifyControl === notify) {
            notifyControl = undefined;
            requestDirect = undefined;
          }
        };
      }, changed: (change, error) => {
        if (change.connected && !status.connected) {
          delete status.controlError;
          renewal.connected();
        }
        status = { ...status, ...change, connected: !signal.aborted && !!change.connected };
        publish();
        if (change.revoked) revoked(error);
      },
    }).then(() => { if (!signal.aborted) shutdown(); });
    status.initialized = true;
    await new Promise(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", resolve, { once: true });
    });
  } finally {
    shutdown();
    try {
      await Promise.all([direct?.close(), dsh?.stop()]);
      await Promise.allSettled([control, renewal?.done, startup, published]);
    } finally {
      await unlink(credentialFile).catch(() => {});
      await closeLocal?.();
      await release();
      process.off("SIGTERM", shutdown);
      process.off("SIGINT", shutdown);
    }
  }
}
