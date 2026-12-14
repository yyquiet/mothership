import { expect, test } from "bun:test";
import { createReleaseUpdate } from "../image/cloud-release-update.mjs";

const dshVersion = "0.2.2-rc.5";
const instanceId = crypto.randomUUID();
const current = "a".repeat(64);
const next = "b".repeat(64);
const descriptor = { format: 1, bootstrapApi: 1, dshVersion, sha256: next, bytes: 1024 };

/** A persisted boot record outlives a simulated loss of the supervisor process. */
async function fixture(initialState: object | null = { selectedSha256: current, previousSha256: null }, failBoot = false) {
  const prepared = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const events: string[] = [];
  const exit = Promise.withResolvers<void>();
  let state: any = initialState;
  let failRecovery = failBoot;
  const installer = async (method: string, value: any) => {
    if (method === "read") return structuredClone(state);
    if (method === "save") state = structuredClone(value);
    if (method === "prepare") return prepared.promise;
    if (method === "local") events.push("local " + value[0]);
  };
  const update = createReleaseUpdate({ dshVersion, instanceId, installer }, {
    async prepare(digest: string) {
      let live = false;
      return {
        exited: exit.promise,
        async start() {
          events.push("start " + digest[0]);
          if (digest === next) await started.promise;
          else if (failRecovery) throw new Error("Recovery failed");
          live = true;
        },
        async stop() { events.push("stop " + digest[0]); live = false; },
        live: () => live,
      };
    },
    report() {},
  });
  await update.boot();
  const request = {
    expectedInstanceId: instanceId, requestId: crypto.randomUUID(), expectedRunningSha256: current,
    expectedRecommendedSha256: next, release: descriptor,
  };
  return { update, request, prepared, started, events, exit, state: () => state, fail: () => { failRecovery = true; } };
}

async function waitUntilIdle(update: ReturnType<typeof createReleaseUpdate>) {
  for (let tries = 0; update.active() && tries < 100; tries++) await Bun.sleep(1);
  expect(update.active()).toBe(false);
}

test("the selected package changes only after readiness and duplicates reuse the durable receipt", async () => {
  const { update, request, prepared, started, events, state } = await fixture();
  expect((await update.apply(request)).status).toBe(202);
  expect(state().operation.requestId).toBe(request.requestId);
  expect((await update.apply(request)).status).toBe(202);
  expect((await update.apply({ ...request, requestId: crypto.randomUUID() })).body.code).toBe("BUSY");
  expect(update.restart()).toBe(false);
  expect(update.status()).toMatchObject({ runningSha256: current, operation: { phase: "preparing" } });
  expect(events).toEqual(["local a", "start a"]);
  prepared.resolve({});
  await Bun.sleep(1);
  expect(update.status()).toMatchObject({ runningSha256: null, selectedSha256: current, operation: { phase: "restarting" } });
  started.resolve();
  await waitUntilIdle(update);
  expect(events).toEqual(["local a", "start a", "stop a", "start b"]);
  expect(state()).toMatchObject({ selectedSha256: next, previousSha256: current });
  expect(await update.apply(request)).toMatchObject({ status: 200, body: { phase: "ready" } });
  expect(update.status().runningSha256).toBe(next);
});

test("failed preparation leaves the old child running and errors do not leak", async () => {
  const { update, request, prepared, events } = await fixture();
  await update.apply(request);
  prepared.reject(Object.assign(new Error("private"), { code: "DOWNLOAD_FAILED" }));
  await waitUntilIdle(update);
  expect(events).toEqual(["local a", "start a"]);
  expect(update.status()).toMatchObject({
    runningSha256: current, selectedSha256: current, operation: { phase: "failed", errorCode: "DOWNLOAD_FAILED" },
  });
});

test("a failed candidate is stopped before an offline rollback, and retries survive reboot", async () => {
  const { update, request, prepared, started, events, state } = await fixture();
  await update.apply(request);
  prepared.resolve({});
  await Bun.sleep(1);
  started.reject(new Error("DSH startup rejected"));
  await waitUntilIdle(update);
  expect(events.slice(-3)).toEqual(["stop b", "local a", "start a"]);
  expect(update.status()).toMatchObject({
    runningSha256: current, selectedSha256: current, operation: { phase: "rolledBack", errorCode: "START_FAILED" },
  });
  const reboot = await fixture(state());
  expect(await reboot.update.apply(request)).toMatchObject({ status: 200, body: { phase: "rolledBack" } });
  expect(reboot.events).toEqual(["local a", "start a"]);
});

test("a crash before commit starts only the last known good version", async () => {
  const { update, request, state, prepared } = await fixture();
  await update.apply(request);
  prepared.resolve({});
  await Bun.sleep(1);
  const reboot = await fixture(state());
  expect(reboot.events).toEqual(["local a", "start a"]);
  expect(reboot.update.status()).toMatchObject({ runningSha256: current, operation: { errorCode: "INTERRUPTED" } });
});

test("rollback failure stops retrying and leaves the current selection available for repair", async () => {
  const { update, request, prepared, started, fail, events } = await fixture();
  await update.apply(request);
  prepared.resolve({});
  await Bun.sleep(1);
  fail();
  started.reject(new Error("failed"));
  await waitUntilIdle(update);
  expect(update.status()).toMatchObject({ runningSha256: null, selectedSha256: current,
    operation: { phase: "failed", errorCode: "ROLLBACK_FAILED" } });
  expect(events.filter(event => event === "start a")).toHaveLength(2);
});

test("first boot without a release remains recoverable and stale operations are rejected", async () => {
  const { update, request, prepared, started } = await fixture(null);
  expect(update.status().selectedSha256).toBeNull();
  expect((await update.apply(request)).body.code).toBe("STATE_CHANGED");
  const repair = { ...request, expectedRunningSha256: null };
  expect((await update.apply({ ...repair, expectedInstanceId: crypto.randomUUID() })).body.code).toBe("INSTANCE_CHANGED");
  expect((await update.apply({ ...repair, release: { ...descriptor, bootstrapApi: 2 } })).body.code).toBe("INCOMPATIBLE_BASE");
  expect((await update.apply(repair)).status).toBe(202);
  prepared.resolve({});
  started.resolve();
  await waitUntilIdle(update);
  expect(update.status().runningSha256).toBe(next);
});

test("cold startup tries the previous digest only once and distinguishes double failure from the old receipt", async () => {
  const previous = "c".repeat(64);
  const { update, events } = await fixture({
    selectedSha256: current, previousSha256: previous,
    operation: { requestId: crypto.randomUUID(), phase: "ready", targetSha256: current, errorCode: null },
  }, true);
  expect(update.status()).toMatchObject({ runningSha256: null, lastError: "ROLLBACK_FAILED" });
  expect(events).toEqual(["local a", "start a", "stop a", "local c", "start c", "stop c"]);
});

test("an unexpected exit is reported independently from the last update", async () => {
  const { exit, update } = await fixture();
  exit.resolve();
  await Bun.sleep(1);
  expect(update.status().lastError).toBe("START_FAILED");
});

test("an unreadable selection never permits cleanup or overwriting the offline recovery pair", async () => {
  const calls: string[] = [];
  let readable = false;
  const installer = async (method: string) => {
    calls.push(method);
    if (method === "read" && readable) return { selectedSha256: current, previousSha256: next };
    throw new Error("storage offline");
  };
  const update = createReleaseUpdate({ instanceId, dshVersion, installer }, { report() {} });
  await update.boot();
  const repair = { requestId: crypto.randomUUID(), expectedInstanceId: instanceId, expectedRunningSha256: null,
    expectedRecommendedSha256: next, release: descriptor };
  expect((await update.apply(repair)).status).toBe(409);
  expect(calls).toEqual(["read", "read"]);
  readable = true;
  await update.apply(repair);
  expect(update.status().selectedSha256).toBe(current);
});

test("losing the candidate while persisting readiness restores the old boot record", async () => {
  let running = current;
  let record = { selectedSha256: current, previousSha256: null };
  const installer = async (method: string, value: typeof record) => {
    if (method === "read") return record;
    if (method === "save") {
      record = structuredClone(value);
      if (value.selectedSha256 === next) running = "";
    }
  };
  const update = createReleaseUpdate({ instanceId, dshVersion, installer }, {
    async prepare(digest: string) {
      return { async start() { running = digest; }, async stop() { running = ""; }, live: () => running === digest };
    },
    report() {},
  });
  await update.boot();
  await update.apply({ expectedInstanceId: instanceId, expectedRunningSha256: current,
    expectedRecommendedSha256: next, requestId: crypto.randomUUID(), release: descriptor });
  await waitUntilIdle(update);
  expect(update.status()).toMatchObject({ runningSha256: current, operation: { phase: "rolledBack" } });
  expect(record).toMatchObject({ selectedSha256: current, previousSha256: null });
});

test("a full disk cannot block offline restart or leave an interrupted update pending", async () => {
  const installer = async (method: string) => {
    if (method === "read") return { selectedSha256: current, previousSha256: null,
      operation: { phase: "preparing", requestId: crypto.randomUUID(), targetSha256: next } };
    if (method === "save") throw new Error("ENOSPC");
  };
  const update = createReleaseUpdate({ instanceId, dshVersion, installer }, {
    async prepare() { return { start: async () => {}, live: () => true }; },
    report() {},
  });
  await update.boot();
  expect(update.status()).toMatchObject({ runningSha256: current, operation: { phase: "failed", errorCode: "INTERRUPTED" } });
});

test("a fallback lost during cold recovery keeps both committed digests for the next boot", async () => {
  const original = { selectedSha256: next, previousSha256: current };
  let record = original;
  let live = true;
  let keep: unknown;
  const installer = async (method: string, value: typeof original) => {
    if (method === "read") return record;
    if (method === "save") {
      record = structuredClone(value);
      live = false;
    }
    if (method === "cleanup") keep = value;
  };
  const update = createReleaseUpdate({ instanceId, dshVersion, installer }, {
    async prepare(digest: string) {
      if (digest === next) throw new Error("current version unavailable");
      return { async start() {}, async stop() {}, live: () => live };
    },
    report() {},
  });
  await update.boot();
  expect(update.status()).toMatchObject({ runningSha256: null, selectedSha256: next, lastError: "ROLLBACK_FAILED" });
  expect(record).toMatchObject(original);
  expect(keep).toEqual([next, current]);
});
