import { workbenchReply } from "./workbench-reply.mjs";
import { expect, test } from "bun:test";
import { createResourceViewerApi } from "../image/resources/api.mjs";
import { createResourceViewerState } from "../image/resources/state.mjs";

const skill = {
  id: "036ba82f-9630-462a-8fbf-46e82919e721", kind: "skill", key: "probe-skill", name: "探针 Skill",
  description: "测试用", versionId: "399c3e0d-ecbb-47bb-adac-541d77c75062", number: 2, current: true, access: "direct",
  versions: [{ versionId: "399c3e0d-ecbb-47bb-adac-541d77c75062", number: 2, name: "探针 Skill", current: true }],
  preference: { enabled: true, revision: 0 },
};
const catalog = { context: { workspaceId: "workspace-a", organizationId: "org-a", organizationName: "组织 A", accountName: "成员 A" },
  leaseMs: 30_000, updatedAt: "2026-12-01T08:00:00Z", resources: [skill] };
const detail = { resource: skill, version: skill.versions[0], files: [{ path: "SKILL.md", size: 10 }] };
const file = { path: "SKILL.md", size: 10, text: "<b>text!" };
const period = { start: "2026-11-30T16:00:00Z", end: "2026-12-31T16:00:00Z", nextResetAt: "2026-12-31T16:00:00Z", timeZone: "Asia/Shanghai" };
const report = { from: period.start, to: period.end, updatedAt: catalog.updatedAt,
  totals: { spend: 0, inputTokens: 0, outputTokens: 0, requests: 1, pending: 1 }, models: [], organizations: [] };
const quota = { budget: 8, configuredBudget: null, used: 0, remaining: 8, paused: false,
  resetCount: 0, nextResetAt: period.nextResetAt, syncError: null };

test.each([401, 403])("resource denial %d purges the leased catalog before a stalled body completes", async status => {
  let cancelled = false;
  const api = createResourceViewerApi(async () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { status }));
  const viewer = createResourceViewerState({ api: { ...api, catalog: async () => catalog, usage: async () => ({ quota, report, period, errors: {} }) } });
  try {
    viewer.setActive(true);
    await Bun.sleep(0);
    expect(viewer.getSnapshot().usage).toBeTruthy();
    viewer.open(skill.id, skill.versionId);
    await Bun.sleep(0);
    expect(viewer.getSnapshot()).toMatchObject({ status: "denied", catalog: null, usage: null, detail: null });
    expect(cancelled).toBe(true);
  } finally { viewer.dispose(); }
});

function fixture({ truncateDelay = false } = {}) {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const queue = [];
  const read = type => (args, signal) => new Promise((resolve, reject) => queue.push({ type, args, signal, resolve, reject }));
  const viewer = createResourceViewerState({
    api: { run: read("run"), catalog: read("catalog"), usage: read("usage"), detail: read("detail"), file: read("file"), preference: read("preference") },
    now: () => now,
    setTimer(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { id, callback, at: now + (truncateDelay ? Math.trunc(delay) : delay) });
      return id;
    },
    clearTimer: id => timers.delete(id),
  });
  const readNext = type => {
    const request = queue.shift();
    expect(request?.type).toBe(type);
    return request;
  };
  const publish = async (type, data) => { readNext(type).resolve(data); await Promise.resolve(); };
  return {
    viewer, readNext, publish, queue, timers,
    elapseWithoutTimers(time) { now += time; },
    advance(time) {
      const end = now + time;
      while (true) {
        const next = Array.from(timers.values()).sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        now = Math.max(now, next.at);
        timers.delete(next.id);
        next.callback();
      }
      now = end;
    },
    async start(usage = { quota, report, period, errors: {} }) {
      viewer.setActive(true);
      await publish("catalog", catalog);
      await publish("usage", usage);
    },
  };
}

test("an in-flight extension form result is discarded after the selected version stops being current", async () => {
  const f = fixture();
  const resource = { ...skill, kind: "extensionResource", extensionTitle: "报表" };
  f.viewer.setActive(true);
  await f.publish("catalog", { ...catalog, resources: [resource] });
  await f.publish("usage", { quota, report, period, errors: {} });
  f.viewer.open(resource.id, resource.versionId);
  await f.publish("detail", { resource, version: resource.versions[0], extensionInputs: { title: "标题" } });
  f.viewer.run({ title: "测试" });
  const pending = f.readNext("run");
  expect(pending.args).toMatchObject({ id: skill.id, versionId: skill.versionId, input: { title: "测试" } });
  f.viewer.refresh();
  await f.publish("catalog", { ...catalog, resources: [{ ...resource, current: false, access: "agent" }] });
  expect(pending.signal.aborted).toBe(true);
  pending.resolve({ text: "stale" });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ result: null, detail: null, notice: "revoked" });
});

test("a saved ordinary preference survives an older catalog response without renewing its display lease", async () => {
  const f = fixture();
  await f.start();
  f.viewer.refresh();
  const oldCatalog = f.readNext("catalog");
  f.viewer.setPreference(skill.id, false);
  const write = f.readNext("preference");
  expect(write.args).toMatchObject({ id: skill.id, enabled: false, revision: 0 });
  expect(f.viewer.getSnapshot().preferencePending).toBe(skill.id);
  expect(f.viewer.getSnapshot().catalog.resources[0].preference.enabled).toBe(true);
  write.resolve({ id: skill.id, preference: { enabled: false, revision: 1 } });
  await Promise.resolve();
  oldCatalog.resolve(catalog);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog.resources[0].preference).toEqual({ enabled: false, revision: 1 });
  expect(f.viewer.getSnapshot().preferencePending).toBeNull();
  f.elapseWithoutTimers(30_001);
  expect(f.viewer.getSnapshot().catalog).toBeNull();
});

test("a failed save preserves the preference and a late write cannot cross a disconnected workspace", async () => {
  const f = fixture();
  await f.start();
  f.viewer.setPreference(skill.id, false);
  f.readNext("preference").reject({ status: 503 });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog.resources[0].preference.enabled).toBe(true);
  expect(f.viewer.getSnapshot().preferenceError).toBeTruthy();
  f.viewer.setPreference(skill.id, false);
  const pending = f.readNext("preference");
  f.viewer.setConnection("generation");
  pending.resolve({ id: skill.id, preference: { enabled: false, revision: 1 } });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog).toBeNull();
  expect(f.viewer.getSnapshot().preferencePending).toBeNull();
});

test("a preference conflict refreshes authoritative choices instead of applying the attempted value", async () => {
  const f = fixture();
  await f.start();
  f.viewer.setPreference(skill.id, false);
  f.readNext("preference").reject({ status: 409 });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog.resources[0].preference.enabled).toBe(true);
  expect(f.readNext("catalog").signal.aborted).toBe(false);
});

test("a successful save during a failed catalog refresh releases controls and recovers through a fresh directory", async () => {
  const f = fixture();
  await f.start();
  f.viewer.setPreference(skill.id, false);
  const write = f.readNext("preference");
  f.viewer.refresh();
  f.readNext("catalog").reject({ status: 503 });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().status).toBe("stale");
  write.resolve({ id: skill.id, preference: { enabled: false, revision: 1 } });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().preferencePending).toBeNull();
  await f.publish("catalog", { ...catalog, resources: [{ ...skill, preference: { enabled: false, revision: 1 } }] });
  expect(f.viewer.getSnapshot().status).toBe("ready");
  f.readNext("usage");
  f.viewer.setPreference(skill.id, true);
  expect(f.readNext("preference").args).toMatchObject({ enabled: true, revision: 1 });
});

test.each(["newer", "agent-only"])("a late save cannot overwrite a %s catalog result", async scenario => {
  const f = fixture();
  await f.start();
  f.viewer.setPreference(skill.id, false);
  const write = f.readNext("preference");
  f.viewer.refresh();
  const current = scenario === "newer" ? { ...skill, preference: { enabled: true, revision: 2 } }
    : { ...skill, current: false, access: "agent", preference: undefined };
  await f.publish("catalog", { ...catalog, resources: [current] });
  write.resolve({ id: skill.id, preference: { enabled: false, revision: 1 } });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog.resources[0].preference).toEqual(current.preference);
  expect(f.viewer.getSnapshot().preferencePending).toBeNull();
});

test("knowledge catalogs and exact Agent knowledge dependencies pass the browser contract", async () => {
  const knowledge = { ...skill, kind: "knowledge", files: undefined };
  const agent = { ...skill, kind: "agent", preference: undefined };
  const api = createResourceViewerApi(async path => workbenchReply(path.endsWith("/catalog")
    ? { ...catalog, resources: [knowledge, agent] }
    : { resource: agent, version: skill.versions[0], instructions: "", dependencies: [{ id: skill.id, kind: "knowledge",
      name: skill.name, versionId: skill.versionId, number: 2 }] }));
  expect((await api.catalog()).resources[0].kind).toBe("knowledge");
  expect((await api.detail({ id: skill.id, versionId: skill.versionId })).dependencies[0].kind).toBe("knowledge");
});

test("preference API sends only the boolean and revision using the browser binding, and rejects a mismatched reply", async () => {
  let responseBinding = "view-a";
  const api = createResourceViewerApi(async (path, options) => {
    expect(path).toBe(`/api/v1/workbench/resources/items/${skill.id}/preference`);
    expect(options.method).toBe("PATCH");
    expect(options.credentials).toBe("same-origin");
    expect(options.headers["X-Mothership-Resource-Binding"]).toBe("view-a");
    expect(JSON.parse(options.body)).toEqual({ enabled: false, revision: 0 });
    return workbenchReply({ id: skill.id, preference: { enabled: false, revision: 1 } },
      { headers: { "X-Mothership-Resource-Binding": responseBinding } });
  });
  const item = { id: skill.id, enabled: false, revision: 0, binding: "view-a" };
  expect((await api.preference(item)).preference.enabled).toBe(false);
  responseBinding = "view-b";
  await expect(api.preference(item)).rejects.toEqual({ status: 401 });
});

test("checks the catalog every 15 seconds and expires a leased result even when refresh hangs", async () => {
  const f = fixture();
  await f.start();
  f.advance(14_999);
  expect(f.queue).toHaveLength(0);
  f.advance(1);
  f.readNext("catalog");
  expect(f.viewer.getSnapshot().usage.report).toEqual(report);
  f.advance(15_000);
  expect(f.viewer.getSnapshot().catalog).toBeNull();
  expect(f.viewer.getSnapshot().usage).toBeNull();
  expect(f.queue).toHaveLength(0);
});

test("a slow success is leased from its request start and an expired response cannot restore it", async () => {
  const f = fixture();
  f.viewer.setActive(true);
  const initial = f.readNext("catalog");
  f.advance(20_000);
  initial.resolve({ ...catalog, leaseMs: 90_000 });
  await Promise.resolve();
  await f.publish("usage", { quota, report, period, errors: {} });
  expect(f.viewer.getSnapshot().catalog).not.toBeNull();
  f.advance(10_000);
  expect(f.viewer.getSnapshot().catalog).toBeNull();
  const refresh = f.readNext("catalog");
  f.advance(30_000);
  refresh.resolve(catalog);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog).toBeNull();
});

test("reads hide expired data even before the expiry callback and return a stable snapshot", async () => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  await f.publish("detail", detail);
  await f.publish("file", file);
  f.advance(15_000);
  f.readNext("catalog");
  f.elapseWithoutTimers(20_000);
  const expired = f.viewer.getSnapshot();
  expect(expired).toMatchObject({ catalog: null, usage: null, detail: null, file: null, stack: [] });
  expect(f.viewer.getSnapshot()).toBe(expired);
  f.advance(0);
  expect(f.viewer.getSnapshot()).toBe(expired);
});

test("an early expiry timer still publishes cleared data when a catalog poll hangs", async () => {
  const f = fixture({ truncateDelay: true });
  const notifications = [];
  f.viewer.subscribe(() => { notifications.push(f.viewer.getSnapshot()); });
  f.advance(0.1);
  f.viewer.setActive(true);
  f.advance(10.3);
  await f.publish("catalog", catalog);
  await f.publish("usage", { quota, report, period, errors: {} });
  f.viewer.open(skill.id, skill.versionId);
  await f.publish("detail", detail);
  await f.publish("file", file);
  f.advance(29_989);
  f.readNext("catalog");
  expect(notifications.at(-1).file).toEqual(file);
  f.advance(1.1);
  const expired = notifications.at(-1);
  expect(expired).toMatchObject({ catalog: null, usage: null, detail: null, file: null });
  expect(f.viewer.getSnapshot()).toBe(expired);
});

test("a catalog arriving after an elapsed lease cannot extend that lease's detail or usage", async () => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  await f.publish("detail", detail);
  await f.publish("file", file);
  f.advance(15_000);
  f.elapseWithoutTimers(20_000);
  await f.publish("catalog", catalog);
  expect(f.viewer.getSnapshot()).toMatchObject({ catalog, usage: null, detail: null, file: null, stack: [] });
  await f.publish("usage", { quota, report, period, errors: {} });
  f.advance(0);
  expect(f.viewer.getSnapshot()).toMatchObject({ catalog, usage: { quota }, detail: null, file: null });
});

test("a revoked version clears an open detail and aborts its pending file", async () => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  expect(f.queue[0].args).toEqual({ id: skill.id, versionId: skill.versionId });
  await f.publish("detail", detail);
  const pending = f.readNext("file");
  f.advance(15_000);
  const newVersion = { versionId: "f0586a82-1f42-442e-8f5b-c901ef0d73f5", number: 3, name: skill.name, current: true };
  await f.publish("catalog", { ...catalog, resources: [{ ...skill, ...newVersion, versions: [newVersion] }] });
  expect(pending.signal.aborted).toBe(true);
  pending.resolve(file);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().detail).toBeNull();
  expect(f.viewer.getSnapshot().file).toBeNull();
  expect(f.viewer.getSnapshot().catalog.resources[0].versionId).toBe(newVersion.versionId);
});

test("a lost native connection clears files and waits for an HTTP recheck on reconnect", async () => {
  const f = fixture();
  f.viewer.setConnection(1);
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  await f.publish("detail", detail);
  await f.publish("file", file);
  expect(f.viewer.getSnapshot().file).toEqual(file);
  f.viewer.setConnection(undefined);
  expect(f.viewer.getSnapshot().status).toBe("stale");
  expect(f.viewer.getSnapshot().file).toBeNull();
  f.viewer.open(skill.id, skill.versionId);
  expect(f.queue).toHaveLength(0);
  f.viewer.setConnection(2);
  expect(f.viewer.getSnapshot().catalog).toBeNull();
  await f.publish("catalog", catalog);
  expect(f.viewer.getSnapshot().status).toBe("ready");
  expect(f.viewer.getSnapshot().detail).toBeNull();
});

test("returning to a visible tab blocks old data and ignores earlier replies until a fresh catalog", async () => {
  const f = fixture();
  await f.start();
  f.viewer.refresh();
  const old = f.readNext("catalog");
  f.viewer.setVisible(false);
  expect(old.signal.aborted).toBe(true);
  f.viewer.setVisible(true);
  expect(f.viewer.getSnapshot().status).toBe("loading");
  expect(f.viewer.getSnapshot().usage).toBeNull();
  old.resolve(catalog);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog).toBeNull();
  await f.publish("catalog", catalog);
  expect(f.viewer.getSnapshot().catalog).not.toBeNull();
});

test.each([
  [{ quota: null, report, period, errors: { quota: "额度错误" } }, "quota", "report"],
  [{ quota, report: null, period, errors: { report: "用量错误" } }, "report", "quota"],
])("a partial usage response preserves the working section", async (data, failing, working) => {
  const f = fixture();
  await f.start(data);
  const { catalog: current, usage } = f.viewer.getSnapshot();
  expect(current.resources).toHaveLength(1);
  expect(usage[failing]).toBeNull();
  expect(usage.errors[failing]).toBe(data.errors[failing]);
  expect(usage[working]).toEqual(data[working]);
});

test.each([
  [40_000, { quota, report, period, errors: {} }],
  [45_000, { quota, report: null, period, errors: { report: "用量错误" } }],
])("usage arriving after %i ms is available under the independently renewed catalog lease", async (elapsed, data) => {
  const f = fixture();
  f.viewer.setActive(true);
  await f.publish("catalog", catalog);
  const usage = f.readNext("usage");
  let renewedAt = 0;
  while (renewedAt + 15_000 <= elapsed) {
    f.advance(15_000);
    await f.publish("catalog", catalog);
    renewedAt += 15_000;
  }
  f.advance(elapsed - renewedAt);
  expect(usage.signal.aborted).toBe(false);
  usage.resolve(data);
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ status: "ready", usageStatus: "ready", usage: data });
  f.elapseWithoutTimers(renewedAt + 30_000 - elapsed);
  expect(f.viewer.getSnapshot()).toMatchObject({ catalog: null, usage: null });
});

test("a denied catalog recheck aborts a slow usage request and ignores its late reply", async () => {
  const f = fixture();
  f.viewer.setActive(true);
  await f.publish("catalog", catalog);
  const pending = f.readNext("usage");
  for (let elapsed = 15_000; elapsed <= 30_000; elapsed += 15_000) {
    f.advance(15_000);
    await f.publish("catalog", catalog);
  }
  f.advance(15_000);
  expect(pending.signal.aborted).toBe(false);
  f.readNext("catalog").reject({ status: 403 });
  await Promise.resolve();
  expect(pending.signal.aborted).toBe(true);
  pending.resolve({ quota, report, period, errors: {} });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ status: "denied", catalog: null, usage: null });
});

test("usage times out after 120 seconds while a renewed catalog remains available", async () => {
  const f = fixture();
  f.viewer.setActive(true);
  await f.publish("catalog", catalog);
  const pending = f.readNext("usage");
  for (let elapsed = 15_000; elapsed < 120_000; elapsed += 15_000) {
    f.advance(15_000);
    await f.publish("catalog", catalog);
  }
  f.advance(14_999);
  expect(f.viewer.getSnapshot().usageStatus).toBe("loading");
  expect(pending.signal.aborted).toBe(false);
  f.advance(1);
  expect(pending.signal.aborted).toBe(true);
  pending.resolve({ quota, report, period, errors: {} });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ status: "ready", catalog, usage: null, usageStatus: "error" });
});

test.each([401, 403])("an HTTP %i from a current request clears the entire workbench", async status => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  f.readNext("detail").reject({ status });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ status: "denied", catalog: null, usage: null, detail: null, file: null });
});

test("an independent usage retry failure keeps its valid directory", async () => {
  const f = fixture();
  await f.start();
  f.viewer.refreshUsage();
  f.readNext("usage").reject({ status: 503 });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ status: "ready", usage: null, usageStatus: "error" });
  expect(f.viewer.getSnapshot().catalog.resources).toHaveLength(1);
});

test("catalog polls leave usage alone until the server timestamp reaches a new budget cycle", async () => {
  const f = fixture();
  await f.start();
  f.advance(15_000);
  await f.publish("catalog", { ...catalog, updatedAt: "2026-12-01T08:00:15Z" });
  expect(f.queue).toHaveLength(0);
  expect(f.viewer.getSnapshot().usage.quota).toEqual(quota);
  f.advance(15_000);
  await f.publish("catalog", { ...catalog, updatedAt: period.end });
  expect(f.viewer.getSnapshot().usage).toBeNull();
  const nextPeriod = { ...period, start: period.end, end: "2027-01-31T16:00:00Z", nextResetAt: "2027-01-31T16:00:00Z" };
  await f.publish("usage", { quota: { ...quota, nextResetAt: nextPeriod.end }, report: null, period: nextPeriod, errors: {} });
  expect(f.viewer.getSnapshot().usage.period.start).toBe(period.end);
});

test.each([true, false])("an old first usage result after a cross-month poll requests the current month once (%j)", async (inCurrentCycle) => {
  const f = fixture();
  f.viewer.setActive(true);
  await f.publish("catalog", { ...catalog, updatedAt: "2026-12-31T15:59:50Z" });
  const oldUsage = f.readNext("usage");
  f.advance(15_000);
  await f.publish("catalog", { ...catalog, updatedAt: "2026-12-31T16:00:05Z" });
  const nextPeriod = { ...period, start: period.end, end: "2027-01-31T16:00:00Z", nextResetAt: "2027-01-31T16:00:00Z" };
  oldUsage.resolve({ quota, report, period, errors: {} });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ usage: null, usageStatus: "loading" });
  const replacement = { quota: null, report: null, period: inCurrentCycle ? nextPeriod : period, errors: {} };
  await f.publish("usage", replacement);
  expect(f.viewer.getSnapshot()).toMatchObject(inCurrentCycle
    ? { usageStatus: "ready", usage: replacement } : { usageStatus: "error", usage: null });
  expect(f.queue).toHaveLength(0);
});

test("a failed catalog recheck immediately clears file content but preserves the original lease", async () => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  await f.publish("detail", detail);
  await f.publish("file", file);
  f.advance(15_000);
  f.readNext("catalog").reject({ status: 503 });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ status: "stale", detail: null, file: null });
  expect(f.viewer.getSnapshot().catalog.resources).toHaveLength(1);
  f.advance(15_000);
  expect(f.viewer.getSnapshot().catalog).toBeNull();
});

test("switching workspace clears old amounts, closes detail, and ignores an old usage reply", async () => {
  const f = fixture();
  await f.start();
  f.viewer.refreshUsage();
  const staleUsage = f.readNext("usage");
  f.viewer.open(skill.id, skill.versionId);
  await f.publish("detail", detail);
  const pending = f.readNext("file");
  f.advance(15_000);
  await f.publish("catalog", { ...catalog, context: { ...catalog.context, workspaceId: "workspace-b" } });
  expect(staleUsage.signal.aborted).toBe(true);
  expect(pending.signal.aborted).toBe(true);
  staleUsage.resolve({ quota, report, period, errors: {} });
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ usage: null, detail: null, file: null });
  expect(f.viewer.getSnapshot().catalog.context.workspaceId).toBe("workspace-b");
});

test("closing detail and disposing ignore requests that finish even after abort", async () => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  const oldDetail = f.readNext("detail");
  f.viewer.close();
  expect(oldDetail.signal.aborted).toBe(true);
  oldDetail.resolve(detail);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().detail).toBeNull();
  f.viewer.refresh();
  const oldCatalog = f.readNext("catalog");
  f.viewer.dispose();
  expect(oldCatalog.signal.aborted).toBe(true);
  expect(f.timers.size).toBe(0);
  oldCatalog.resolve(catalog);
  await Promise.resolve();
  expect(f.viewer.getSnapshot()).toMatchObject({ catalog: null, usage: null, detail: null, file: null });
});

test("a detail 404 hides the affected version while starting a fresh catalog check", async () => {
  const f = fixture();
  await f.start();
  f.advance(15_000);
  const olderCatalog = f.readNext("catalog");
  f.viewer.open(skill.id, skill.versionId);
  f.readNext("detail").reject({ status: 404 });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().detail).toBeNull();
  expect(f.viewer.getSnapshot().catalog.resources).toEqual([]);
  expect(olderCatalog.signal.aborted).toBe(true);
  olderCatalog.resolve(catalog);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().catalog.resources).toEqual([]);
  await f.publish("catalog", { ...catalog, resources: [] });
  expect(f.viewer.getSnapshot().catalog.resources).toEqual([]);
});

test("the dependency stack preserves exact historical IDs across version changes and back", async () => {
  const f = fixture();
  const oldVersion = { versionId: "04d68280-9b25-4265-8801-06235dccd953", number: 1, name: "上一版", current: false };
  const withHistory = { ...skill, versions: [...skill.versions, oldVersion] };
  const agentId = "39be783c-52de-465a-9947-f4ab66b622fc";
  const agent = { ...skill, name: "Agent", key: "probe-agent", kind: "agent", id: agentId };
  f.viewer.setActive(true);
  await f.publish("catalog", { ...catalog, resources: [withHistory, agent] });
  await f.publish("usage", { quota, report, period, errors: {} });
  f.viewer.open(agent.id, agent.versionId);
  await f.publish("detail", { resource: agent, version: agent.versions[0], instructions: "text", dependencies: [] });
  f.viewer.openDependency(skill.id, oldVersion.versionId);
  expect(f.readNext("detail").args).toEqual({ id: skill.id, versionId: oldVersion.versionId });
  f.viewer.openVersion(skill.versionId);
  expect(f.readNext("detail").args).toEqual({ id: skill.id, versionId: skill.versionId });
  f.viewer.back();
  expect(f.readNext("detail").args).toEqual({ id: agentId, versionId: agent.versionId });
  expect(f.viewer.getSnapshot().stack).toEqual([{ id: agentId, versionId: agent.versionId }]);
});

test("the file API encodes the exact path and uses the existing same-origin session", async () => {
  const path = "examples/比较 & 校验 #1.md";
  const controller = new AbortController();
  const api = createResourceViewerApi(async (url, init) => {
    expect(url).toBe(`/api/v1/workbench/resources/items/${skill.id}/file?versionId=${skill.versionId}&path=examples%2F%E6%AF%94%E8%BE%83+%26+%E6%A0%A1%E9%AA%8C+%231.md`);
    expect(init).toMatchObject({ method: "GET", cache: "no-store", credentials: "same-origin", signal: controller.signal });
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    return workbenchReply({ ...file, path });
  });
  await expect(api.file({ id: skill.id, versionId: skill.versionId, path }, controller.signal)).resolves.toEqual({ ...file, path });
});

test("the API rejects standalone HTML and a detail for the wrong version", async () => {
  const standalone = createResourceViewerApi(async () => new Response("<main>DSH</main>", { headers: { "content-type": "text/html" } }));
  await expect(standalone.catalog()).rejects.toEqual({ invalid: true });
  const wrong = createResourceViewerApi(async () => workbenchReply(detail));
  await expect(wrong.detail({ id: skill.id, versionId: "other-version" })).rejects.toEqual({ invalid: true });
  const retired = createResourceViewerApi(async () => Response.json(catalog));
  await expect(retired.catalog()).rejects.toEqual({ invalid: true });
});

test("an interrupted JSON response is a transport failure", async () => {
  const broken = createResourceViewerApi(async () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError("Connection closed")); },
  }), { headers: { "content-type": "application/json" } }));
  await expect(broken.usage()).rejects.toEqual({ transport: true });
});

test("a returning tab reopens its verified version and file using fresh content", async () => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  const files = [...detail.files, { path: "notes.md", size: 4 }];
  await f.publish("detail", { ...detail, files });
  await f.publish("file", file);
  f.viewer.openFile("notes.md");
  await f.publish("file", { path: "notes.md", text: "old" });
  f.viewer.setVisible(false);
  f.elapseWithoutTimers(45_000);
  f.viewer.setVisible(true);
  expect(f.viewer.getSnapshot().file).toBeNull();
  expect(f.viewer.getSnapshot().detail).toBeNull();
  expect(f.viewer.getSnapshot().restoringDetail).toBe(true);
  await f.publish("catalog", catalog);
  expect(f.viewer.getSnapshot().stack).toEqual([{ id: skill.id, versionId: skill.versionId }]);
  await f.publish("usage", { quota, report, period, errors: {} });
  const interrupted = f.readNext("detail");
  f.viewer.setVisible(false);
  f.viewer.setVisible(true);
  interrupted.resolve({ ...detail, files });
  await f.publish("catalog", catalog);
  await f.publish("usage", { quota, report, period, errors: {} });
  await f.publish("detail", { ...detail, files });
  expect(f.viewer.getSnapshot().filePath).toBe("notes.md");
  await f.publish("file", { path: "notes.md", text: "new" });
  expect(f.viewer.getSnapshot().file.text).toBe("new");
});

test.each(["revoked", "new binding", "new connection", "explicit close"])("tab restoration drops the selection after %s", async change => {
  const f = fixture();
  await f.start();
  f.viewer.open(skill.id, skill.versionId);
  const old = f.readNext("detail");
  f.viewer.setVisible(false);
  if (change === "new connection") f.viewer.setConnection(2);
  f.viewer.setVisible(true);
  if (change === "explicit close") f.viewer.close();
  await f.publish("catalog", change === "revoked" ? { ...catalog, resources: [] }
    : change === "new binding" ? { ...catalog, context: { ...catalog.context, binding: "new" } } : catalog);
  old.resolve(detail);
  await Promise.resolve();
  expect(f.viewer.getSnapshot().stack).toEqual([]);
  expect(f.viewer.getSnapshot().detail).toBeNull();
  if (change === "revoked") expect(f.viewer.getSnapshot().notice).toBe("revoked");
});

test("a partial usage response retains only the current trace, never old error text or sync diagnostics", async () => {
  const requestId = crypto.randomUUID();
  const data = { quota: { ...quota, syncError: "PRIVATE_SYNC" }, report: null, period, errors: { report: "PRIVATE_PROVIDER" } };
  const api = createResourceViewerApi(async () => Response.json({ requestId, data }, { headers: { "X-Request-Id": requestId } }));
  const usage = await api.usage();
  expect(usage).toMatchObject({ requestId, quota: { syncError: true }, errors: { report: "个人用量暂时不可用，请稍后重试。" } });
  expect(JSON.stringify(usage)).not.toContain("PRIVATE");
  data.quota.syncError = null;
  data.report = report;
  expect(await api.usage()).not.toHaveProperty("requestId");
});

test("a resource error stays on its original request and is cleared before retry, identity change or lease expiry", async () => {
  const f = fixture();
  await f.start();
  const requestId = crypto.randomUUID();
  f.viewer.open(skill.id, skill.versionId);
  f.readNext("detail").reject({ status: 429, requestId });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().detailFailure).toEqual({ status: 429, requestId });
  f.viewer.retryDetail();
  expect(f.viewer.getSnapshot().detailFailure).toBeNull();
  await f.publish("detail", detail);
  f.readNext("file").reject({ status: 503, requestId });
  await Promise.resolve();
  expect(f.viewer.getSnapshot().fileFailure.requestId).toBe(requestId);
  f.elapseWithoutTimers(30_001);
  expect(JSON.stringify(f.viewer.getSnapshot())).not.toContain(requestId);
});

test("a mixed-version usage gateway cannot swap quota and report codes or attach stale reasons to successful sections", async () => {
  const errorCodes = { quota: "MODEL_PERSONAL_QUOTA_UNAVAILABLE", report: "MODEL_PERSONAL_REPORT_UNAVAILABLE" };
  const data = { quota: null, report, period, errors: { quota: "PRIVATE" }, errorCodes };
  const api = createResourceViewerApi(async () => workbenchReply(data));
  expect((await api.usage()).errorCodes).toEqual({ quota: errorCodes.quota });
  data.errorCodes.quota = errorCodes.report;
  expect(await api.usage()).not.toHaveProperty("errorCodes");
  delete data.errorCodes;
  const legacy = await api.usage();
  expect(legacy).not.toHaveProperty("errorCodes");
  expect(legacy.report).toEqual(report);
  expect(JSON.stringify(legacy)).not.toContain("PRIVATE");
});
