import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readManifest } from "./managed.mjs";
import { createResourceRuntime } from "./resource-runtime.mjs";

export const name = "mothership-managed-resources";
export const inject = ["llm", "skills", "tools", "agents", "agentPresets", "settings", "agentDefaultModel"];

/** Watches the authorized inventory without reloading DSH's profile or personal settings. */
export function apply(ctx, { root }) {
  const origin = process.env.MOTHERSHIP_RESOURCE_ORIGIN;
  const credential = process.env.MOTHERSHIP_RESOURCE_TOKEN;
  const rawInterval = Number(process.env.MOTHERSHIP_SYNC_INTERVAL_MS ?? 5000);
  if (!Number.isSafeInteger(rawInterval) || rawInterval < 1000 || rawInterval > 60_000) throw new Error("Invalid resource sync interval");
  const controller = new AbortController();
  const { signal } = controller;
  const runtime = createResourceRuntime(ctx, { root, origin, credential });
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
    let applied;
    while (!signal.aborted) {
      let sync = "unknown";
      try {
        const next = await readManifest(origin, credential, signal);
        if (signal.aborted) break;
        if (next.digest !== applied) {
          if (lastState !== undefined) await updateStatus("pending");
          // A partially applied inventory never counts as a completed revision.
          applied = undefined;
          if (await runtime.apply(next.manifest)) applied = next.digest;
        }
        sync = applied === next.digest ? "current" : "pending";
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
