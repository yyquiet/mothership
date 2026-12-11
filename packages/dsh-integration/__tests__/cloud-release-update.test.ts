import { expect, test } from "bun:test";
import { createReleaseUpdate } from "../image/cloud-release-update.mjs";

const dshVersion = "0.2.2-rc.5";
const instanceId = crypto.randomUUID();
const current = "a".repeat(64);
const next = "b".repeat(64);
const descriptor = { format: 1, bootstrapApi: 1, dshVersion, sha256: next, bytes: 1024 };
const manifest = {};

/** Uses a controlled installer and child process to assert when the relay interrupts DSH. */
async function fixture() {
  const prepared = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const old = { sha256: current, manifest };
  let ready = false;
  let childrenStarted = 0;
  let childrenStopped = 0;
  const installer = async (method: string) => {
    if (method === "selected") return old;
    if (method === "prepare") return prepared.promise;
    return undefined;
  };
  const update = createReleaseUpdate({ dshVersion, instanceId, installer }, {
    prepareOverlay: async () => ({ root: "/tmp/test" }),
    discardOverlay: async () => {},
    stop: async () => { if (ready) childrenStopped++; ready = false; },
    start: async () => {
      if (++childrenStarted > 1) await started.promise;
      ready = true;
    },
    ready: () => ready,
    report: () => {},
  });
  expect(update.startSelected(true)).toBe(true);
  await waitUntilIdle(update);
  const request = {
    expectedInstanceId: instanceId, requestId: crypto.randomUUID(), expectedRunningSha256: current,
    expectedRecommendedSha256: next, release: descriptor,
  };
  return { update, request, prepared, started, stops: () => childrenStopped };
}

async function waitUntilIdle(update: ReturnType<typeof createReleaseUpdate>) {
  for (let tries = 0; update.active() && tries < 20; tries++) await Bun.sleep(1);
  expect(update.active()).toBe(false);
}

test("update keeps DSH ready until preparation succeeds and serializes duplicate confirmations", async () => {
  const { update, request, prepared, started, stops } = await fixture();
  expect(update.apply(request).status).toBe(202);
  expect(update.apply(request).status).toBe(202);
  expect(update.apply({ ...request, requestId: crypto.randomUUID() }).body).toMatchObject({ code: "BUSY" });
  expect(update.status()).toMatchObject({ runningSha256: current, operation: { phase: "preparing" } });
  expect(stops()).toBe(0);
  prepared.resolve(manifest);
  await Bun.sleep(1);
  expect(update.status()).toMatchObject({ runningSha256: null, selectedSha256: next, operation: { phase: "restarting" } });
  started.resolve();
  await waitUntilIdle(update);
  expect(stops()).toBe(1);
  expect(update.apply(request)).toMatchObject({ status: 200, body: { phase: "ready" } });
  expect(update.status().runningSha256).toBe(next);
});

test("failed download preserves the healthy child and failed startup leaves a recoverable selection", async () => {
  const preparation = await fixture();
  expect(preparation.update.apply(preparation.request).status).toBe(202);
  preparation.prepared.reject(Object.assign(new Error("download failed"), { code: "DOWNLOAD_FAILED" }));
  await waitUntilIdle(preparation.update);
  expect(preparation.stops()).toBe(0);
  expect(preparation.update.status()).toMatchObject({
    runningSha256: current, selectedSha256: current, operation: { phase: "failed", errorCode: "DOWNLOAD_FAILED" },
  });

  const activation = await fixture();
  expect(activation.update.apply(activation.request).status).toBe(202);
  activation.prepared.resolve(manifest);
  await Bun.sleep(1);
  activation.started.reject(new Error("DSH startup rejected"));
  await waitUntilIdle(activation.update);
  expect(activation.stops()).toBe(1);
  expect(activation.update.status()).toMatchObject({
    runningSha256: null, selectedSha256: next, operation: { phase: "failed", errorCode: "START_FAILED" },
  });
});
