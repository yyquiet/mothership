import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { writePrivate } from "../instance/storage.mjs";
import { devicePath } from "../transport/platform.mjs";
import { openChannel } from "../transport/channel.mjs";
import { NativeReadyTimeout, runDsh } from "./dsh.mjs";

const managedRoot = fileURLToPath(new URL("../../managed", import.meta.url));

/** Prepares an instance-local patch, using the release's native plugin artifacts when supplied. */
async function managedPatch(path, identity, expected) {
  const plugins = [];
  const runtime = join(path, "run", "managed");
  // Previous DSH has fully stopped under the instance lock before rebuilding its ephemeral Skill root.
  await rm(runtime, { recursive: true, force: true });
  for (const [id, relative, config] of [
    ["mothership-appearance", "appearance/host.mjs"],
    ["mothership-workbench", "workbench/host.mjs", { consoleUrl: identity.platformOrigin }],
    ["mothership-managed-resources", "runtime-sync.mjs", { root: runtime }],
    ["mothership-resource-viewer", "resources/host.mjs"],
    ["mothership-app-export", "app-export/host.mjs"],
    ["mothership-plugin-market", "plugins/host.mjs"],
  ]) {
    const name = join(managedRoot, relative);
    if ((await stat(name).catch(() => null))?.isFile()) {
      plugins.push({ id, name, ...(config ? { config } : {}) });
      expected.add(id);
    }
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

/** Native authentication may succeed even if a managed Host failed to activate. */
async function verifyRuntime(path, expected, phase) {
  const { origin, cookie } = dsh.target();
  const response = await fetch(origin, { headers: { cookie }, redirect: "error", signal: AbortSignal.timeout(4000) });
  const html = await response.text();
  if (!response.ok || !html.includes("@deepseek-ai/dsh-client-ui-directory-picker-browse") ||
      expected.has("mothership-appearance") && !html.includes("__MOTHERSHIP_APPEARANCE__") ||
      expected.has("mothership-workbench") && !html.includes("__MOTHERSHIP_WORKBENCH__") ||
      expected.has("mothership-app-export") && !html.includes("@mothership/dsh-app-export") ||
      expected.has("mothership-resource-viewer") && !html.includes("@mothership/dsh-resources") ||
      expected.has("mothership-plugin-market") && !html.includes("@mothership/dsh-plugins"))
    throw new Error("DSH web extensions did not activate.");
  if (expected.has("mothership-managed-resources")) {
    phase("resources");
    // This directory is recreated only after the sync plugin activates, even when the platform is offline.
    const root = join(path, "run", "managed", "skills");
    for (let tries = 0; tries < 30; tries++) {
      if ((await stat(root).catch(() => null))?.isDirectory()) return;
      await sleep(100);
    }
    throw new Error("DSH resource sync did not activate.");
  }
}

async function startVerified({ path, nativeReadyMs }, expected) {
  // Older supervisors stop this process after 40s. Keep their original single 35s attempt.
  const extended = Number.isSafeInteger(nativeReadyMs) && nativeReadyMs > 0 && nativeReadyMs <= 60_000;
  const readyMs = extended ? nativeReadyMs : 35_000;
  const attempts = [];
  const startedAt = new Date().toISOString();
  for (let i = 0; i < (extended ? 2 : 1); i++) {
    const native = {};
    const durationsMs = {};
    let step = "prepare";
    let since = performance.now();
    const phase = next => {
      const now = performance.now();
      durationsMs[step] = Math.round(now - since);
      since = now;
      step = next;
    };
    let result;
    try {
      expected.clear();
      await dsh.start({ readyMs, phase, native });
      phase("extensions");
      await verifyRuntime(path, expected, phase);
      result = dsh.target() ? "READY" : "NATIVE_PROCESS_EXITED";
    } catch (error) {
      if (error instanceof NativeReadyTimeout) result = "NATIVE_READY_TIMEOUT";
      else if (step === "prepare") result = "PREPARE_FAILED";
      else if (!dsh.target()) result = "NATIVE_PROCESS_EXITED";
      else result = step === "resources" ? "RESOURCE_SYNC_FAILED" : "EXTENSIONS_FAILED";
    }
    if (stopping) return;
    phase(null);
    if (result !== "READY") await dsh.stop();
    attempts.push({ result, durationsMs, native });
    // runDsh.start rejects only after the previous native process has exited.
    if (result !== "NATIVE_READY_TIMEOUT") break;
  }
  // Only fixed labels and measurements cross this boundary. Never persist native output or URLs.
  const result = attempts.at(-1).result;
  // A successful rollback must not erase the failed candidate's diagnostic.
  const file = result === "READY" ? "startup.json" : "startup-failure.json";
  await writePrivate(join(path, "run", file), { startedAt, readyMs, attempts }).catch(() => {});
  return { result, attempts };
}

// The fixed supervisor retains the device identity and control socket across upgrades.
if (!process.connected) throw new Error("A supervisor is required to run a workbench.");
const channels = new Map();
const budget = { used: 0, max: 200 * 1024 * 1024 };
let dsh;
let platform;
let stopping = false;

function reset() {
  for (const peer of channels.values()) peer.terminate();
  channels.clear();
}

async function stop() {
  if (stopping) return;
  stopping = true;
  reset();
  try { await dsh?.stop(); }
  finally { process.exit(0); }
}

process.once("disconnect", stop);
process.on("message", message => {
  if (stopping) return;
  if (message.type === "stop") return void stop();
  if (message.type === "start" && !dsh) {
    const { path, projectDirectory, entry, credentialFile, identity } = message;
    platform = identity.platformOrigin;
    const expected = new Set();
    let verified = false;
    const report = state => {
      if (stopping || !process.connected || !verified && state !== "starting") return;
      // Only a compatible supervisor receives the in-memory native credentials.
      const target = state === "ready" && message.directApi === 1 ? dsh.target() : undefined;
      process.send(target ? { state, directApi: 1, target } : { state });
    };
    dsh = runDsh({ path, projectDirectory, entry, overlay: () => managedPatch(path, identity, expected),
      captureErrors: message.startupLogApi === 1,
      environment: {
        MOTHERSHIP_RESOURCE_ORIGIN: platform,
        MOTHERSHIP_CONSOLE_URL: platform,
        MOTHERSHIP_RESOURCE_TOKEN_FILE: credentialFile,
        MOTHERSHIP_WORKSPACE_ID: identity.workbenchId,
        MOTHERSHIP_RESOURCE_INSTANCE_ID: identity.instanceId,
      },
      notification: report,
    });
    void startVerified(message, expected).then(reportData => {
      if (stopping) return;
      const { result, attempts } = reportData;
      if (result === "READY" && dsh.target()) {
        verified = true;
        return report("ready");
      }
      // process.exit() can discard the last queued IPC frame. Wait for the write or disconnect.
      if (!process.connected) return stop();
      process.send({ state: "failed", startupFailure: result === "READY" ? "NATIVE_PROCESS_EXITED" : result,
        ...(message.startupLogApi === 1 ? { attempts } : {}) }, stop);
    }).catch(stop);
    return;
  }
  if (message.type === "reset") return reset();
  if (message.type === "cancel") return channels.get(message.channelId)?.terminate();
  const target = dsh?.target();
  if (message.type !== "open" || !target || channels.size >= 64 || channels.has(message.channelId)) return;
  const peer = openChannel({ WebSocket, platform, devicePath, channel: message, target, budget });
  channels.set(message.channelId, peer);
  peer.once("close", () => {
    if (channels.get(message.channelId) === peer) channels.delete(message.channelId);
  });
});
