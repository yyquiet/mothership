import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { acquireLock, readRecord, writePrivate } from "../instance/storage.mjs";
import { platformClient } from "../transport/platform.mjs";
import { runControl } from "../transport/control.mjs";
import { createCredentialRenewal } from "./credential.mjs";
import { startLocalControl } from "./local-control.mjs";
import { createSupervisorRuntime } from "./runtime-process.mjs";

const dshEntry = fileURLToPath(new URL("../../node_modules/@deepseek-ai/dsh/lib/bin.js", import.meta.url));
const launcherPackage = fileURLToPath(new URL("../../package.json", import.meta.url));

/** Runs one exclusive, detachable workbench supervisor and owns its cleanup. */
export async function supervise(path, identity) {
  const run = join(path, "run");
  const statusFile = join(run, "control.json");
  const credentialFile = join(run, "runtime.json");
  const operationFile = join(run, "restart-receipts.json");
  const release = await acquireLock(join(run, "supervisor.lock"));
  if (!release) return;
  const cancellation = new AbortController();
  const signal = cancellation.signal;
  let status = { connected: false, dshState: "starting", revoked: false, stopping: false,
    bindingGeneration: identity.bindingGeneration, instanceId: identity.instanceId };
  const shutdown = () => {
    status = { ...status, stopping: true, connected: false };
    cancellation.abort();
  };
  let closeLocal;
  let dsh;
  let control;
  let renewal;
  let startup;
  try {
    await unlink(credentialFile).catch(() => {});
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    closeLocal = await startLocalControl({ path: statusFile, status: () => status, stop: shutdown });
    const call = platformClient(identity.platformOrigin, fetch, signal);
    const revoked = () => { status = { ...status, revoked: true, connected: false }; shutdown(); };
    const metadata = await readRecord(launcherPackage);
    let notifyControl;
    dsh = await createSupervisorRuntime({ path, identity, entry: dshEntry, signal, credentialFile,
      changed: () => {
        if (dsh) status = { ...status, dshState: dsh.state() };
        notifyControl?.();
      },
    });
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
    renewal = createCredentialRenewal({ identity, call, path: credentialFile, signal, revoked, issued: () => {
      startup ??= dsh.start().catch(() => {});
    } });
    control = runControl({ WebSocket, identity, call, dsh, launcherVersion: metadata.version,
      dshVersion: metadata.dependencies["@deepseek-ai/dsh"], signal, restart, subscribe: notify => {
        notifyControl = notify;
        return () => { if (notifyControl === notify) notifyControl = undefined; };
      }, changed: change => {
        if (change.connected && !status.connected) renewal.connected();
        status = { ...status, ...change, connected: !signal.aborted && !!change.connected };
        if (change.revoked) revoked();
      },
    }).then(() => { if (!signal.aborted) shutdown(); });
    await new Promise(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", resolve, { once: true });
    });
  } finally {
    shutdown();
    try {
      await dsh?.stop();
      await Promise.allSettled([control, renewal?.done, startup]);
    } finally {
      await unlink(credentialFile).catch(() => {});
      await closeLocal?.();
      await release();
      process.off("SIGTERM", shutdown);
      process.off("SIGINT", shutdown);
    }
  }
}
