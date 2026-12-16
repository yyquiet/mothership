import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { acquireLock, readRecord, writePrivate } from "../instance/storage.mjs";
import { encoded, PlatformError, platformClient, proof } from "../transport/platform.mjs";
import { runControl } from "../transport/control.mjs";
import { startDirect } from "./direct.mjs";
import { startLocalControl } from "./local-control.mjs";
import { createSupervisorRuntime } from "./runtime-process.mjs";

const dshEntry = fileURLToPath(new URL("../../node_modules/@deepseek-ai/dsh/lib/bin.js", import.meta.url));
const launcherPackage = fileURLToPath(new URL("../../package.json", import.meta.url));

async function credential({ identity, call, path, signal, issued, revoked }) {
  let retry = 1000;
  while (!signal.aborted) {
    try {
      const grant = await call("/runtime-tokens", await proof(identity.platformOrigin, call, "runtime", identity));
      const expires = Date.parse(grant.expiresAt);
      if (grant.tokenType !== "Bearer" || grant.instanceId !== identity.instanceId ||
          !grant.accessToken?.startsWith("lwr1.") || !encoded(grant.accessToken.slice(5), 32) || !(expires > Date.now()))
        throw new Error("Invalid runtime credential.");
      await writePrivate(path, { tokenType: grant.tokenType, accessToken: grant.accessToken,
        expiresAt: grant.expiresAt, instanceId: grant.instanceId });
      issued();
      retry = 1000;
      await sleep(Math.max(1000, expires - Date.now() - 60_000), undefined, { signal });
    } catch (error) {
      if (signal.aborted) break;
      if (error instanceof PlatformError && (error.status === 403 || error.code === "GENERATION_CHANGED")) {
        revoked();
        break;
      }
      const token = await readRecord(path).catch(() => null);
      if (token && !(Date.parse(token.expiresAt) > Date.now())) await unlink(path).catch(() => {});
      await sleep(retry, undefined, { signal }).catch(() => {});
      retry = Math.min(30_000, retry * 2);
    }
  }
}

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
  let direct;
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
    let requestDirect;
    dsh = await createSupervisorRuntime({ path, identity, entry: dshEntry, signal, credentialFile,
      changed: () => {
        if (dsh) status = { ...status, dshState: dsh.state() };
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
    control = runControl({ WebSocket, identity, call, dsh, launcherVersion: metadata.version,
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
      }, changed: change => {
        status = { ...status, ...change, connected: !signal.aborted && !!change.connected };
        if (change.revoked) revoked();
      },
    }).then(() => { if (!signal.aborted) shutdown(); });
    renewal = credential({ identity, call, path: credentialFile, signal, revoked, issued: () => {
      startup ??= dsh.start().catch(() => {});
    } });
    await new Promise(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", resolve, { once: true });
    });
  } finally {
    shutdown();
    try {
      await Promise.all([direct?.close(), dsh?.stop()]);
      await Promise.allSettled([control, renewal, startup]);
    } finally {
      await unlink(credentialFile).catch(() => {});
      await closeLocal?.();
      await release();
      process.off("SIGTERM", shutdown);
      process.off("SIGINT", shutdown);
    }
  }
}
