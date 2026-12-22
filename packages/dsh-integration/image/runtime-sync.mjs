import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { emptyManifest, readManifest } from "./managed.mjs";
import { createRuntimeCredential } from "./runtime-credential.mjs";
import { createResourceRuntime } from "./resource-runtime.mjs";

export const name = "mothership-managed-resources";
export const inject = ["llm", "skills", "tools", "agentPresets", "settings", "agentDefaultModel", "systemPrompt", "fs", "profileContext", "pluginManager"];

/** Watches the authorized inventory without reloading DSH's profile or personal settings. */
export function apply(ctx, { root }) {
  const credentials = createRuntimeCredential();
  const { origin } = credentials;
  const rawInterval = Number(process.env.MOTHERSHIP_SYNC_INTERVAL_MS ?? 5000);
  if (!Number.isSafeInteger(rawInterval) || rawInterval < 1000 || rawInterval > 60_000) throw new Error("Invalid resource sync interval");
  const controller = new AbortController();
  const { signal } = controller;
  const runtime = createResourceRuntime(ctx, { root, origin, credentials });
  const status = join(root, "status.json");

  async function publish(sync) {
    await writeFile(status + ".next", JSON.stringify({ sync }), { mode: 0o600 });
    await rename(status + ".next", status);
  }

  let lastState;
  async function updateStatus(sync) {
    if (lastState === sync) return;
    try { await publish(sync); lastState = sync; }
    catch { ctx.logger.warn("Mothership resource sync status unavailable"); }
  }

  async function poll() {
    await mkdir(join(root, "skills"), { recursive: true, mode: 0o700 });
    let applied;
    let appliedRevision;
    while (!signal.aborted) {
      let sync = "unknown";
      try {
        const credential = await credentials.read().catch(error => { if (!credentials.local) throw error; return null; });
        const next = credential ? await readManifest(origin, credential.token, signal, credentials.local) :
          { manifest: emptyManifest, digest: "credential-unavailable" };
        if (signal.aborted) break;
        const revision = credential?.revision;
        if (next.digest !== applied || revision !== appliedRevision) await updateStatus("pending");
        // Native personal preset generations can change without a manifest revision.
        applied = await runtime.apply(next.manifest, revision) ? next.digest : undefined;
        appliedRevision = revision;
        sync = credential ? applied === next.digest ? "current" : "pending" : "unknown";
      } catch {
        if (signal.aborted) break;
        if (lastState !== "unknown") ctx.logger.warn("Mothership resource sync unavailable; will retry");
      }
      await updateStatus(sync);
      try { await sleep(rawInterval, undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
  }

  // Preset inspection waits for Host activation; it must run outside this plugin's apply.
  let polling;
  void ctx.fiber.await().then(() => {
    if (!signal.aborted) polling = poll().catch(() => ctx.logger.warn("Mothership resource sync stopped"));
  }, () => undefined);
  ctx.effect(() => async () => {
    controller.abort();
    // An apply that did not activate has no polling work to await.
    await polling;
    await runtime.dispose();
  });
}
