import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeUpdate } from "@mothership/dsh-integration/runtime-update";
import { localUpdates } from "../../../packages/local-workbench-launcher/src/supervisor/updates.mjs";

const instanceId = crypto.randomUUID();
const first = { sequence: 1, sha256: "a".repeat(64), bytes: 120, keyId: "d".repeat(64),
  baseSha256: "e".repeat(64), bootstrapApi: 1, dshVersion: "1.0.0", format: 1 };
const next = { ...first, sha256: "b".repeat(64), sequence: 2 };
const confirm = (release, running = first.sha256) => ({
  requestId: crypto.randomUUID(), expectedInstanceId: instanceId, expectedRunningSha256: running,
  expectedRecommendedSha256: release.sha256, release,
});

async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "runtime-test-"));
  const events = [];
  const cache = new Map([[first.sha256, first]]);
  let failure;
  function supervisor(initial = first) {
    return localUpdates({
      createRuntimeUpdate, path, instanceId, base: { release: initial },
      store: {
        async seed() { cache.set(initial.sha256, initial); },
        async prepare(release) {
          events.push("verify");
          if (failure === "verify") throw Object.assign(new Error(), { code: "INTEGRITY_FAILED" });
          cache.set(release.sha256, release);
          return { directory: "stage", release };
        },
        async local(digest) { return { directory: "cache", release: cache.get(digest) }; },
        async cleanup() {},
      },
      prepare: async ({ release }) => {
        let live = false;
        return {
          async start() {
            events.push("start" + release.sequence);
            if (failure === "start" && release.sequence === 2) throw Error("failed");
            live = true;
          },
          live: () => live,
          async stop() { events.push("stop" + release.sequence); live = false; },
        };
      },
    });
  }
  return { path, events, supervisor, fail: phase => { failure = phase; },
    [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}

test("resuming with a newer compatible launcher does not silently opt into its embedded runtime", async () => {
  await using task = await fixture();
  const original = task.supervisor();
  await original.start();
  await original.stop();
  const latest = task.supervisor(next);
  await latest.start();
  expect(task.events).toEqual(["start1", "stop1", "start1"]);
  await latest.stop();
});

test("cold failure restores the previous package and preserves the highest confirmed sequence", async () => {
  await using task = await fixture();
  const original = task.supervisor();
  await original.start();
  await original.command("update", confirm(next));
  await original.idle();
  await original.stop();
  task.fail("start");
  const fresh = task.supervisor();
  await fresh.start();
  expect((await fresh.command("diagnostic")).body.runtimeUpdate).toMatchObject({
    runningSha256: first.sha256, operation: { phase: "rolledBack" },
  });
  expect((await fresh.command("update", confirm(first))).status).toBe(409);
  expect((await fresh.command("update", confirm({ ...next, sha256: "c".repeat(64) }))).status).toBe(409);
  await fresh.stop();
});

test("a signed release replaces the runtime only once, survives restart and rejects a downgrade", async () => {
  await using task = await fixture();
  const update = task.supervisor();
  await update.start();
  expect(update.state()).toBe("ready");
  const request = confirm(next);
  expect((await update.command("update", { ...request, expectedInstanceId: crypto.randomUUID() })).status).toBe(409);
  expect((await update.command("update", request)).status).toBe(202);
  await update.idle();
  expect(task.events).toEqual(["start1", "verify", "stop1", "start2"]);
  await update.stop();
  const fresh = task.supervisor();
  await fresh.start();
  expect((await fresh.command("update", request)).body.phase).toBe("ready");
  expect((await fresh.command("update", confirm(first, next.sha256))).status).toBe(409);
  expect((await fresh.command("diagnostic")).body.runtimeUpdate.runningSha256).toBe(next.sha256);
  expect((await fresh.command("restart")).status).toBe(202);
  await fresh.idle();
  expect(task.events.slice(-3)).toEqual(["start2", "stop2", "start2"]);
  await fresh.stop();
});

for (const failure of ["verify", "start"]) test("failed " + failure + " keeps the original runtime available", async () => {
  await using task = await fixture();
  const update = task.supervisor();
  await update.start();
  task.fail(failure);
  expect((await update.command("update", confirm(next))).status).toBe(202);
  await update.idle();
  expect((await update.command("diagnostic")).body).toMatchObject({
    dsh: "ready", runtimeUpdate: { runningSha256: first.sha256,
      operation: { phase: failure === "verify" ? "failed" : "rolledBack" } },
  });
  expect(task.events).toEqual(failure === "verify" ? ["start1", "verify"] : ["start1", "verify", "stop1", "start2", "stop2", "start1"]);
  await update.stop();
});
