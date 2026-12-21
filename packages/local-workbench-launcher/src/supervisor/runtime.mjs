import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { writePrivate } from "../instance/storage.mjs";
import { devicePath } from "../transport/platform.mjs";
import { openChannel } from "../transport/channel.mjs";
import { runDsh } from "./dsh.mjs";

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
async function verifyRuntime(path, expected) {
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
    // This directory is recreated only after the sync plugin activates, even when the platform is offline.
    const root = join(path, "run", "managed", "skills");
    for (let tries = 0; tries < 30; tries++) {
      if ((await stat(root).catch(() => null))?.isDirectory()) return;
      await sleep(100);
    }
    throw new Error("DSH resource sync did not activate.");
  }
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
      if (stopping || !process.connected || state === "ready" && !verified) return;
      // Only a compatible supervisor receives the in-memory native credentials.
      const target = state === "ready" && message.directApi === 1 ? dsh.target() : undefined;
      process.send(target ? { state, directApi: 1, target } : { state });
    };
    dsh = runDsh({ path, projectDirectory, entry, overlay: () => managedPatch(path, identity, expected),
      environment: {
        MOTHERSHIP_RESOURCE_ORIGIN: platform,
        MOTHERSHIP_CONSOLE_URL: platform,
        MOTHERSHIP_RESOURCE_TOKEN_FILE: credentialFile,
        MOTHERSHIP_WORKSPACE_ID: identity.workbenchId,
        MOTHERSHIP_RESOURCE_INSTANCE_ID: identity.instanceId,
      },
      notification: report,
    });
    void dsh.start().then(async () => {
      await verifyRuntime(path, expected);
      verified = true;
      if (dsh.target()) report("ready");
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
