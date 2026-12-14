import { rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { acquireLock, readRecord, writePrivate } from "../instance/storage.mjs";
import { encoded, PlatformError, platformClient, proof } from "../transport/platform.mjs";
import { runControl } from "../transport/control.mjs";
import { startLocalControl } from "./local-control.mjs";
import { runDsh } from "./dsh.mjs";

const dshEntry = fileURLToPath(new URL("../../node_modules/@deepseek-ai/dsh/lib/bin.js", import.meta.url));
const launcherPackage = fileURLToPath(new URL("../../package.json", import.meta.url));
const managedRoot = fileURLToPath(new URL("../../managed", import.meta.url));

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

/** Prepares an instance-local patch, using the release's native plugin artifacts when supplied. */
async function managedPatch(path, identity) {
  const plugins = [];
  const runtime = join(path, "run", "managed");
  // Previous DSH has fully stopped under the instance lock before rebuilding its ephemeral Skill root.
  await rm(runtime, { recursive: true, force: true });
  for (const [id, relative, config] of [
    ["mothership-appearance", "appearance/host.mjs", { consoleUrl: identity.platformOrigin }],
    ["mothership-managed-resources", "runtime-sync.mjs", { root: runtime }],
    ["mothership-resource-viewer", "resources/host.mjs"],
    ["mothership-plugin-market", "plugins/host.mjs"],
  ]) {
    const name = join(managedRoot, relative);
    if ((await stat(name).catch(() => null))?.isFile()) plugins.push({ id, name, ...(config ? { config } : {}) });
  }
  // DSH only sees the loopback listener, but the browser may be on another device.
  const patch = [
    { id: "directory-picker", disabled: true },
    { insert: [
      { id: "directory-picker-browse", name: "@deepseek-ai/dsh-host-directory-picker-browse" },
      { id: "ui-directory-picker-browse", name: "@deepseek-ai/dsh-client-ui-directory-picker-browse" },
      ...plugins,
    ] },
  ];
  if (plugins.length) patch.push(
    { id: "ui-settings-account", disabled: true },
    { id: "ui-account-notifications", disabled: true },
  );
  const overlay = join(path, "run", "managed.patch.json");
  await writePrivate(overlay, patch);
  return overlay;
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
    dsh = runDsh({ path, projectDirectory: identity.projectDirectory, entry: dshEntry, overlay: () => managedPatch(path, identity),
      environment: {
        MOTHERSHIP_RESOURCE_ORIGIN: identity.platformOrigin,
        MOTHERSHIP_CONSOLE_URL: identity.platformOrigin,
        MOTHERSHIP_RESOURCE_TOKEN_FILE: credentialFile,
        MOTHERSHIP_WORKSPACE_ID: identity.workbenchId,
        MOTHERSHIP_RESOURCE_INSTANCE_ID: identity.instanceId,
      },
      notification: (_dshState, diagnosticCode) => {
        status = { ...status, diagnosticCode };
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
    control = runControl({ WebSocket, identity, call, dsh, launcherVersion: metadata.version,
      dshVersion: metadata.dependencies["@deepseek-ai/dsh"], signal, restart, subscribe: notify => {
        notifyControl = notify;
        return () => { if (notifyControl === notify) notifyControl = undefined; };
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
      await dsh?.stop();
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
