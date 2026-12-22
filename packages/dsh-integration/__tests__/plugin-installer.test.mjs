import { installerFixture } from "./installer-fixture.mjs";
import { createLedger } from "../image/plugin-ledger.mjs";
import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile, link } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dirs = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixture(options = {}) {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "ms-plugin-install-")));
  if (!options.root) dirs.push(root);
  return installerFixture(root, options);
}

test("the default plugin ledger follows the launcher's DSH home and keeps the cloud fallback", async () => {
  const home = await mkdtemp(join(tmpdir(), "Local Workbench "));
  dirs.push(home);
  const previous = process.env.DSH_HOME;
  let ledger;
  try {
    process.env.DSH_HOME = home;
    ledger = createLedger();
    delete process.env.DSH_HOME;
    expect(createLedger().home).toBe("/data/home");
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
  expect(ledger.home).toBe(home);
  const bytes = Buffer.from("local plugin");
  const id = await ledger.archive(bytes, digest(bytes));
  expect(await readFile(join(home, "mothership", "plugins", id + ".tgz"))).toEqual(bytes);
});

test.each([false, true])("a first checkpoint left on disk resumes the original install (update: %s)", async (update) => {
  const f = await fixture();
  if (update) await f.service.install(f.publish());
  const input = f.publish("1.3.0");
  const save = f.ledger.save;
  f.ledger.save = async (row) => {
    await save(row);
    if (row.phase === "checking") throw Error("interrupted after rename");
  };
  await expect(f.service.install(input)).rejects.toThrow("interrupted after rename");
  f.ledger.save = save;

  const boot = f.reboot();
  const [pending] = await boot.observations();
  expect(pending).toMatchObject({
    operationId: input.operationId, resumable: true, resumeAction: update ? "update" : "install",
  });
  const result = await boot.resume({ resourceId: pending.resourceId, operationId: pending.operationId });
  expect(result).toMatchObject({ phase: "done", observed: "running", operationId: input.operationId });
  expect(f.calls.filter(call => call === "install:1.3.0")).toHaveLength(1);
  expect((await boot.observations())[0].resumable).toBe(false);
});

test("native inventory recognizes local packages without consulting enterprise records", async () => {
  const f = await fixture();
  f.personal("/private/development.tgz");
  f.ledger.list = () => { throw Error("Enterprise history is unavailable"); };
  expect(await f.service.inventory()).toMatchObject([{
    packageName: f.packageName, packageVersion: "1.0.0", enabled: true, running: true, observed: "running",
  }]);
  f.selection(false);
  expect(await f.service.inventory()).toMatchObject([{ enabled: false, running: false, observed: "disabled" }]);
  await f.manager.removeBundle();
  expect(await f.service.inventory()).toEqual([]);
});

test("native reinstall of the same package version invalidates cached managed ownership", async () => {
  const f = await fixture();
  await f.service.install(f.publish());
  const [report] = await f.service.observations();
  expect((await f.service.inventory())[0].nativeIdentity).toBe(report.nativeIdentity);
  f.personal();
  const [local] = await f.service.inventory();
  expect(local.packageVersion).toBe(report.packageVersion);
  expect(local.nativeIdentity).not.toBe(report.nativeIdentity);
  expect(await f.service.resolveManaged(f.packageName)).toBe(null);
});

test("disabled roots identify enabled Bundles sharing their active components", async () => {
  const f = await fixture();
  f.personal();
  const bundles = f.manager.listBundles;
  f.manager.listBundles = async () => {
    const [pkg] = await bundles();
    return [{ ...pkg, enabled: false }, { ...pkg, name: "composed-root" }];
  };
  expect(await f.service.inventory()).toMatchObject([
    { packageName: f.packageName, enabled: false, running: true, runningVia: ["composed-root"] },
    { packageName: "composed-root", enabled: true, runningVia: [] },
  ]);
});

test("native removal overrides a retained managed installation record", async () => {
  const f = await fixture(), target = f.publish();
  await f.service.install(target);
  await f.manager.removeBundle();
  expect((await f.ledger.get(f.resourceId)).active.versionId).toBe(target.versionId);
  expect(await f.service.inventory()).toEqual([]);
});

test("native inventory failures and workspace changes never become an empty installed list", async () => {
  const f = await fixture();
  const broken = f.reopen({ ...f.manager, listBundles: async () => { throw Error("native unavailable"); } });
  await expect(broken.inventory()).rejects.toThrow();
  const changed = f.reopen({ ...f.manager, listBundles: async () => { f.instanceId = randomUUID(); return []; } });
  await expect(changed.inventory()).rejects.toMatchObject({ code: "identity-unavailable" });
});

test("managed detail explains a disabled bundle whose components remain live", async () => {
  const f = await fixture();
  await f.service.install(f.publish());
  f.selection(false);
  const bundles = f.manager.listBundles;
  f.manager.listBundles = async () => (await bundles()).map(pkg => ({ ...pkg, rows: [{ entryId: "entry", moduleName: f.packageName }] }));
  f.manager.listPlugins = async () => [{ entryId: "entry", moduleName: f.packageName, fiberPhase: "active" }];
  expect(await f.service.resolveManaged(f.packageName)).toMatchObject({ observed: "unknown", running: true, nativeEnabled: false });
});

test("generated private archive and atomic ledger reject symlink ancestors, symlink and hardlinked records", async () => {
  const f = await fixture(),
    target = f.publish();
  await f.service.install(target);
  const dir = join(f.root, "mothership", "plugins");
  const names = await readdir(dir);
  const record = names.find((x) => x.endsWith(".json"));
  expect(record).toBeDefined();
  const path = join(dir, record);
  const outside = join(f.root, "outside");
  await writeFile(outside, "private");
  await rm(path);
  await symlink(outside, path);
  await expect(f.service.install({ ...target, operationId: randomUUID() })).rejects.toThrow();
  await rm(path);
  await link(outside, path);
  await expect(f.service.install({ ...target, operationId: randomUUID() })).rejects.toThrow();
  expect(await readFile(outside, "utf8")).toBe("private");
  await rm(join(f.root, "mothership"), { recursive: true });
  await mkdir(join(f.root, "elsewhere"));
  await symlink(join(f.root, "elsewhere"), join(f.root, "mothership"));
  await expect(f.service.install({ ...target, operationId: randomUUID() })).rejects.toThrow();
  expect(await readdir(join(f.root, "elsewhere"))).toEqual([]);
});

test("staged install, repeated operation and Host restart preserve native off preference with one association", async () => {
  const f = await fixture(),
    v = f.publish();
  expect(await f.service.install(v)).toMatchObject({ observed: "running", versionId: v.versionId });
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
  f.selection(false);
  const row = await f.reopen().install({ ...v, operationId: randomUUID() });
  expect(row).toMatchObject({ observed: "disabled", userEnabled: false });
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
  expect(f.reports.at(-1)).toMatchObject({ resourceId: f.resourceId, versionId: v.versionId, userEnabled: false });
});
for (const failure of [408, 429, 503, "network", "stream"]) {
  test("download interruption preserves the original operation for resume: " + failure, async () => {
    const downloads = [];
    const f = await fixture({ download(id, version) {
      downloads.push([id, version]);
      if (downloads.length > 1) return;
      if (failure === "stream") return new Response(new ReadableStream({ start(controller) { controller.error(Error("lost")); } }));
      if (failure === "network") throw new TypeError("unreachable");
      throw Object.assign(Error("runtime-unavailable"), { status: failure });
    } });
    const input = f.publish();
    const error = await f.service.install(input).catch(error => error);
    expect(error.code).toBe("runtime-unavailable");
    expect(error.terminal).not.toBe(true);
    expect(f.calls).toEqual([]);
    const boot = f.reboot();
    const { operationId, resourceId, versionId } = input;
    expect((await boot.observations())[0]).toMatchObject({ operationId, resumable: true, reason: "runtime-unavailable" });
    expect(await boot.resume({ resourceId, operationId })).toMatchObject({ operationId, phase: "done", versionId });
    expect(downloads).toEqual([[resourceId, versionId], [resourceId, versionId]]);
    expect(f.calls.filter(call => call.startsWith("install:"))).toHaveLength(1);
  });
}

test.each(["short", "archive-X.0.0"])("rejects truncated or wrong bytes %s before native changes", async (bytes) => {
  const f = await fixture();
  f.download = Buffer.from(bytes);
  await expect(f.service.install(f.publish())).rejects.toMatchObject({ code: "archive-integrity" });
  expect(f.calls).toEqual([]);
});
test("revocation after staging cannot activate", async () => {
  const f = await fixture(),
    v = f.publish();
  f.afterInstall = () => {
    f.denied = v.versionId;
  };
  await expect(f.service.install(v)).rejects.toThrow();
  expect(f.calls).toEqual(["install:1.0.0"]);
});
test("personal same-name installation before or after managed install never gains managed controls", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.personal();
  expect(await f.service.resolveManaged(f.packageName)).toBeNull();
  await expect(f.service.install(f.publish("2.0.0"))).rejects.toThrow();
  const other = await fixture();
  other.personal();
  await expect(other.service.install(other.publish())).rejects.toThrow();
  expect(other.calls).toEqual([]);
});
test("lost native install reply is reconciled from exact staged source and activated only on retry", async () => {
  const f = await fixture(),
    v = f.publish();
  f.lost = true;
  await expect(f.service.install(v)).rejects.toThrow();
  expect(f.calls).toEqual(["install:1.0.0"]);
  expect(await f.reopen().install(v)).toMatchObject({ observed: "running" });
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
});
test("native lock rejection leaves retryable absent install", async () => {
  const f = await fixture(),
    v = f.publish();
  f.lock = true;
  await expect(f.service.install(v)).rejects.toThrow();
  f.lock = false;
  expect(await f.reopen().install(v)).toMatchObject({ observed: "running" });
});
test.each(["allowed", "denied", "failed"])("failed update permits only authorized restoration (%s)", async (mode) => {
  const f = await fixture(),
    v1 = f.publish();
  await f.service.install(v1);
  const v2 = f.publish("2.0.0");
  f.failEnable = mode === "failed" ? ["1.0.0", "2.0.0"] : ["2.0.0"];
  f.afterInstall = (version) => {
    if (version === "2.0.0" && mode === "denied") f.denied = v1.versionId;
  };
  await expect(f.service.install(v2)).rejects.toThrow();
  expect(f.calls.filter((c) => c === "install:1.0.0")).toHaveLength(mode === "denied" ? 1 : 2);
  if (mode === "allowed") expect(f.reports.at(-1)).toMatchObject({ versionId: v1.versionId, observed: "running" });
  else expect(f.reports.at(-1)?.observed).not.toBe("running");
});
test("disable with pending restart preserves actual live state and safe native diagnostics", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.restart = true;
  expect(await f.service.setEnabled({ ...v, operationId: randomUUID(), enabled: false })).toMatchObject({
    observed: "restart-required",
    running: true,
    native: { application: "restart-required", restartReason: "no-hmr", warnings: ["existing-row"] },
  });
});
test("a lost platform receipt replays the settled generation without another native operation", async () => {
  const f = await fixture(),
    v = f.publish();
  f.loseReceipt = true;
  await expect(f.service.install(v)).rejects.toThrow();
  const report = f.reports[0];
  await f.reopen().install(v);
  expect(f.reports.at(-1)).toEqual(report);
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
});
test("rollback associates the newly installed native link and rejects individual reuse of the same archived source", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.failEnable = ["2.0.0"];
  await expect(f.service.install(f.publish("2.0.0"))).rejects.toThrow();
  expect(await f.service.resolveManaged(f.packageName)).toMatchObject({
    observed: "running",
    versionId: v.versionId,
  });
  const source = f.source().slice(5);
  f.personal(source);
  expect(await f.service.resolveManaged(f.packageName)).toBeNull();
});
test("external native mutation already waiting for its profile lock blocks managed native calls", async () => {
  const f = await fixture(),
    v = f.publish();
  f.service.nativeOperation({ id: "outside", phase: "started", reason: "remove", target: f.packageName });
  await expect(f.service.install(v)).rejects.toThrow("busy");
  expect(f.calls).toEqual([]);
  f.service.nativeOperation({
    id: "outside",
    phase: "settled",
    reason: "remove",
    target: f.packageName,
    application: "failed",
  });
  expect(await f.service.install(v)).toMatchObject({ observed: "running" });
});
test("interleaving native mutation during install halts before activation", async () => {
  const f = await fixture();
  f.afterInstall = () =>
    f.service.nativeOperation({ id: "outside", phase: "started", reason: "bundle", target: f.packageName });
  await expect(f.service.install(f.publish())).rejects.toThrow();
  expect(f.calls).toEqual(["install:1.0.0"]);
});
test("an applied external native removal permanently retires the original source even when its file is reused", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  await f.service.nativeOperation({ id: "delete", phase: "started", reason: "remove", target: f.packageName });
  await f.service.nativeOperation({
    id: "delete",
    phase: "settled",
    reason: "remove",
    target: f.packageName,
    application: "applied",
  });
  expect(await f.reopen().resolveManaged(f.packageName)).toBeNull();
});
test("a configured entry with a failed native fiber cannot become a running receipt", async () => {
  const f = await fixture(),
    v = f.publish();
  f.fiberPhase = "failed";
  await expect(f.service.install(v)).rejects.toThrow();
  expect(f.reports.at(-1)).toMatchObject({ observed: "failed" });
});
test("a newer local policy generation during activation check survives the stale install", async () => {
  const f = await fixture(),
    v = f.publish();
  f.afterInstall = () => {
    f.beforeExact = async () => {
      const row = await f.ledger.get(f.resourceId);
      row.generation++;
      row.policy = "denied";
      row.userEnabled = false;
      row.phase = "policy-disabled";
      await f.ledger.save(row);
    };
  };
  await expect(f.service.install(v)).rejects.toThrow();
  expect(await f.ledger.get(f.resourceId)).toMatchObject({
    phase: "policy-disabled",
    policy: "denied",
    userEnabled: false,
  });
  expect(f.calls).toEqual(["install:1.0.0"]);
});

test("an observed uninstall retires a staged source whose native receipt was lost", async () => {
  const f = await fixture(),
    v = f.publish();
  f.lost = true;
  await expect(f.service.install(v)).rejects.toThrow("outcome-unknown");
  const source = f.source().slice(5);
  await f.service.nativeOperation({ id: "external", phase: "started", reason: "remove", target: f.packageName });
  await f.service.nativeOperation({
    id: "external",
    phase: "settled",
    reason: "remove",
    target: f.packageName,
    application: "applied",
  });
  f.personal(source);
  f.selection(false);
  await expect(f.reopen().install(v)).rejects.toThrow("personal-conflict");
  expect(f.calls).toEqual(["install:1.0.0"]);
  expect(await f.service.resolveManaged(f.packageName)).toBeNull();
  expect(f.reports.at(-1).observed).toBe("unknown");
});

test("when removal finished without a reply and the candidate is withdrawn, the original authorized version is restored", async () => {
  const f = await fixture(),
    old = f.publish(),
    candidate = f.publish("2.0.0");
  await f.service.install(old);
  f.lostRemove = true;
  await expect(f.service.install(candidate)).rejects.toThrow("outcome-unknown");
  expect(f.source()).toBeUndefined();
  f.denied = candidate.versionId;
  await expect(f.reopen().install({ ...candidate, operationId: randomUUID() })).rejects.toThrow("restored");
  expect(f.calls).toEqual(["install:1.0.0", "on", "off", "remove", "install:1.0.0", "on"]);
  expect(f.reports.at(-1)).toMatchObject({
    versionId: old.versionId,
    policy: "allowed",
    observed: "running",
    operationId: candidate.operationId,
  });
});

test("a managed toggle keeps the profile locked until the final ledger write settles", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers(),
    save = f.ledger.save;
  f.ledger.save = async (row) => {
    if (row.phase === "done" && !row.userEnabled) {
      entered.resolve();
      await release.promise;
    }
    return save(row);
  };
  const change = f.service.setEnabled({ ...v, operationId: randomUUID(), enabled: false });
  try {
    await Promise.race([
      entered.promise,
      new Promise((_, reject) => setTimeout(() => reject(Error("save not reached")), 1500)),
    ]);
    await expect(f.service.install({ ...v, operationId: randomUUID() })).rejects.toThrow("busy");
  } finally {
    release.resolve();
    await change;
  }
  expect(f.reports.at(-1).observed).toBe("disabled");
});

/** Drive a failed candidate back to the old version awaiting its native restart. */
async function pendingRestore() {
  const f = await fixture(),
    old = f.publish(),
    candidate = f.publish("2.0.0");
  await f.service.install(old);
  f.failEnable = ["2.0.0"];
  f.afterInstall = (version) => {
    f.restart = version === "1.0.0";
  };
  const pending = await f.service.install(candidate);
  return { f, old, candidate, pending };
}

test("pending native restore keeps the original operation, actual running state and authorized old version across restart", async () => {
  const { f, old, candidate, pending } = await pendingRestore();
  expect(pending).toMatchObject({
    operationId: candidate.operationId,
    phase: "waiting-restart",
    recovering: true,
    versionId: old.versionId,
    observed: "restart-required",
    running: false,
    native: { application: "restart-required", restartReason: "no-hmr" },
  });
  const resume = { resourceId: f.resourceId, operationId: candidate.operationId };
  expect(await f.service.resume(resume)).toMatchObject({
    phase: "waiting-restart",
    operationId: candidate.operationId,
  });
  f.selection(true);
  f.restart = false;
  const boot = await f.reboot();
  await expect(boot.resume({ ...resume, operationId: randomUUID() })).rejects.toThrow();
  await expect(boot.resume(resume)).rejects.toThrow("restored");
  expect(f.reports.at(-1)).toMatchObject({
    versionId: old.versionId,
    operationId: candidate.operationId,
    observed: "running",
  });
  expect(f.calls.filter((c) => c === "install:1.0.0")).toHaveLength(2);
});

test("a withdrawn candidate never sets the active old version's policy to denied", async () => {
  const f = await fixture(),
    old = f.publish(),
    candidate = f.publish("2.0.0");
  await f.service.install(old);
  f.denied = candidate.versionId;
  await expect(f.service.install(candidate)).rejects.toThrow();
  expect(f.reports.at(-1)).toMatchObject({ versionId: old.versionId, observed: "running", policy: "allowed" });
  f.denied = old.versionId;
  await expect(f.service.setEnabled({ ...old, enabled: true, operationId: randomUUID() })).rejects.toThrow();
  expect(f.reports.at(-1)).toMatchObject({ versionId: old.versionId, policy: "denied" });
});

test("successfully restored retries release only the unreferenced failed candidate archive", async () => {
  const f = await fixture(),
    old = f.publish(),
    candidate = f.publish("2.0.0");
  await f.service.install(old);
  f.failEnable = ["2.0.0"];
  const oldFile = f.source().slice(5),
    dir = join(f.root, "mothership", "plugins");
  for (let i = 0; i < 3; i++) {
    await expect(f.service.install({ ...candidate, operationId: randomUUID() })).rejects.toThrow("restored");
    expect((await readdir(dir)).filter((n) => n.endsWith(".tgz"))).toEqual([oldFile.split("/").at(-1)]);
    expect(await readFile(oldFile, "utf8")).toBe("archive-1.0.0");
  }
});

test("a restarted Host leaves a matching unsealed native source unknown", async () => {
  const f = await fixture(),
    v = f.publish();
  f.lost = true;
  await expect(f.service.install(v)).rejects.toThrow("outcome-unknown");
  const pending = await f.ledger.get(f.resourceId);
  // A process can exit after the native operation and before it records the observed installation fingerprint.
  delete pending.target.identity;
  await f.ledger.save(pending);
  await expect(f.reboot().install(v)).rejects.toThrow("outcome-unknown");
  expect(f.calls).toEqual(["install:1.0.0"]);
  expect(f.reports.at(-1).observed).toBe("unknown");
});

test("a temporary exact failure after restart preserves the original recovery until the service returns", async () => {
  const { f, old, candidate, pending } = await pendingRestore();
  const input = { resourceId: f.resourceId, operationId: candidate.operationId };
  f.selection(true);
  const boot = f.reboot(),
    priorCalls = [...f.calls];
  f.beforeExact = () => {
    throw Object.assign(Error("service unavailable"), { status: 503 });
  };
  await expect(boot.resume(input)).rejects.toMatchObject({ code: "runtime-unavailable", status: 503 });
  const interrupted = await f.ledger.get(f.resourceId);
  expect(interrupted).toMatchObject({
    id: pending.id,
    operationId: input.operationId,
    recovering: true,
    previous: { versionId: old.versionId },
    target: { versionId: candidate.versionId },
  });
  expect(f.calls).toEqual(priorCalls);
  await expect(boot.resume(input)).rejects.toThrow("restored");
  expect(f.calls).toEqual(priorCalls);
  expect(f.reports.at(-1)).toMatchObject({
    versionId: old.versionId,
    operationId: input.operationId,
    observed: "running",
    policy: "allowed",
  });
});

test("a reopened Host can resume a recovery interrupted immediately after its restoring checkpoint", async () => {
  const { f, old, candidate, pending } = await pendingRestore();
  const input = { resourceId: f.resourceId, operationId: candidate.operationId };
  f.selection(true);
  const save = f.ledger.save;
  f.ledger.save = async (row) => {
    await save(row);
    if (row.phase === "restoring") throw Error("simulated process exit");
  };
  await expect(f.reboot().resume(input)).rejects.toThrow("simulated process exit");
  f.ledger.save = save;
  expect(await f.ledger.get(f.resourceId)).toMatchObject({
    id: pending.id,
    phase: "restoring",
    recovering: true,
    operationId: input.operationId,
  });
  const boot = f.reboot(),
    priorCalls = [...f.calls];
  await expect(boot.resume({ ...input, operationId: randomUUID() })).rejects.toThrow("reconcile-required");
  let checked;
  f.beforeExact = (resource, version) => {
    checked = [resource, version];
  };
  await expect(boot.resume(input)).rejects.toThrow("restored");
  expect(checked).toEqual([f.resourceId, old.versionId]);
  expect(f.calls).toEqual(priorCalls);
  expect(f.reports.at(-1)).toMatchObject({
    versionId: old.versionId,
    operationId: input.operationId,
    observed: "running",
    policy: "allowed",
  });
});

function answer(request, allowed = true) {
  const items = request.items.map((item) => ({ ...item, allowed, reason: allowed ? "allowed" : "organization" }));
  return { ...request, complete: true, items, policyDigest: digest(JSON.stringify(items)) };
}
test("synchronizes the installed exact version, retains intent and corrects a known denial even offline", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.publish("2.0.0");
  let allowed = false;
  f.policyReply = (req) => {
    expect(req.items).toEqual([{ resourceId: f.resourceId, versionId: v.versionId }]);
    return answer(req, allowed);
  };
  await f.service.syncPolicy();
  const denied = await f.lastReport();
  expect(denied).toMatchObject({ userEnabled: true, policy: "denied", observed: "disabled" });
  const source = f.source();
  f.selection(true);
  const reply = f.policyReply;
  f.policyReply = () => {
    throw Error("offline");
  };
  await f.reopen().syncPolicy();
  expect(f.calls).toEqual(["install:1.0.0", "on", "off", "off"]);
  f.policyReply = reply;
  allowed = true;
  await f.service.syncPolicy();
  expect(await f.lastReport()).toMatchObject({ policy: "allowed", observed: "disabled", userEnabled: true });
  expect((await f.lastReport()).generation).toBeGreaterThan(denied.generation);
  expect(f.source()).toBe(source);
  expect(await f.service.resolveManaged(f.packageName)).toMatchObject({ manualEnableRequired: true });
  await f.service.setEnabled({
    ...v,
    enabled: true,
    operationId: randomUUID(),
    enableEpoch: (await f.service.resolveManaged(f.packageName)).enableEpoch,
  });
  expect(await f.lastReport()).toMatchObject({ policy: "allowed", observed: "running", userEnabled: true });
});
test("policy disabling reports an active native fiber until an explicit process restart", async () => {
  const f = await fixture();
  await f.service.install(f.publish());
  f.restart = true;
  f.policyReply = (req) => answer(req, false);
  await f.service.syncPolicy();
  expect(await f.lastReport()).toMatchObject({ observed: "restart-required", userEnabled: true, policy: "denied" });
  expect(await f.service.resolveManaged(f.packageName)).toMatchObject({ running: true });
  f.selection(false);
  await f.reboot().syncPolicy();
  expect(await f.lastReport()).toMatchObject({ observed: "disabled", userEnabled: true, policy: "denied" });
});
test("a failed policy request cannot switch off a personally owned installation or change a member's off intent", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.selection(false);
  f.policyReply = () => {
    throw Error("host unavailable");
  };
  await f.service.syncPolicy();
  expect(await f.lastReport()).toMatchObject({ userEnabled: false, observed: "disabled", policy: "allowed" });
  f.policyReply = (req) => answer(req, false);
  f.personal();
  await f.service.syncPolicy();
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
  expect(await f.lastReport()).toMatchObject({ userEnabled: false, observed: "unknown" });
});
test("a first-boot denied context can revoke a D3 ledger only with a matching workspace and current instance", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  const row = await f.ledger.get(f.resourceId);
  delete row.runtimeBinding;
  await f.ledger.save(row);
  for (const binding of [
    undefined,
    { workspaceId: randomUUID(), instanceId: f.instanceId },
    { workspaceId: f.workspaceId, instanceId: randomUUID() },
    { workspaceId: f.workspaceId, instanceId: f.instanceId },
  ]) {
    f.contextError = Object.assign(Error("workspace-denied"), { status: 403, code: "workspace-denied", binding });
    await f.reopen().syncPolicy();
    expect((await f.ledger.get(f.resourceId)).policy).toBe(
      binding?.workspaceId === f.workspaceId && binding.instanceId === f.instanceId ? "denied" : "allowed",
    );
  }
  expect(f.calls).toEqual(["install:1.0.0", "on", "off"]);
});
test("a newer member generation wins over a delayed background denial", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.policyReply = async (req) => {
    await f.service.setEnabled({ ...v, enabled: false, operationId: randomUUID() });
    return answer(req, false);
  };
  await f.service.syncPolicy();
  expect(await f.ledger.get(f.resourceId)).toMatchObject({
    policy: "allowed",
    observed: "disabled",
    userEnabled: false,
  });
});
test("a profile override retains running observations and retries until the effective selection turns off", async () => {
  const f = await fixture();
  await f.service.install(f.publish());
  f.override = true;
  f.policyReply = (req) => answer(req, false);
  await f.service.syncPolicy();
  expect(await f.ledger.get(f.resourceId)).toMatchObject({
    policy: "denied",
    userEnabled: true,
    observed: "running",
    native: { application: "overridden" },
  });
  f.override = false;
  await f.service.syncPolicy();
  expect(await f.ledger.get(f.resourceId)).toMatchObject({ policy: "denied", userEnabled: true, observed: "disabled" });
});
test("a restarted Host issues a later policy generation even after unchanged successful polls", async () => {
  const f = await fixture(),
    issued = [];
  await f.service.install(f.publish());
  f.policyReply = (req) => {
    issued.push(req.generation);
    return answer(req);
  };
  for (let i = 0; i < 5; i++) await f.service.syncPolicy();
  await f.reopen().syncPolicy();
  expect(issued.at(-1)).toBeGreaterThan(issued.at(-2));
});
test("wrong workspace or generation in the platform receipt leaves the local observation pending for replay", async () => {
  const f = await fixture(),
    v = f.publish();
  f.receiptOverride = { workspaceId: randomUUID() };
  await expect(f.service.install(v)).rejects.toThrow("receipt-pending");
  f.receiptOverride = { generation: -1 };
  await expect(f.service.install(v)).rejects.toThrow("receipt-pending");
  f.receiptOverride = {};
  expect(await f.service.install(v)).toMatchObject({ observed: "running", policy: "allowed" });
  expect(new Set(f.reports.map((r) => r.generation)).size).toBe(1);
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
});
test("an unclassified exact lookup failure cannot turn into a background revocation", async () => {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  f.beforeExact = () => {
    throw Object.assign(Error("proxy not found"), { status: 404 });
  };
  await expect(f.service.setEnabled({ ...v, enabled: true, operationId: randomUUID() })).rejects.toThrow();
  f.policyReply = () => {
    throw Error("offline");
  };
  await f.service.syncPolicy();
  expect(await f.ledger.get(f.resourceId)).toMatchObject({ policy: "allowed", observed: "running" });
  expect(f.calls).toEqual(["install:1.0.0", "on"]);
});

test("a pre-revocation pending enable can only observe after reboot, until a fresh enable", async () => {
  const f = await fixture(),
    version = f.publish();
  await f.service.install(version);
  await f.service.setEnabled({ ...version, enabled: false, operationId: randomUUID() });
  f.restart = true;
  const earlier = { ...version, enabled: true, operationId: randomUUID() };
  expect(await f.service.setEnabled(earlier)).toMatchObject({ phase: "waiting-restart" });
  f.policyReply = (req) => answer(req, false);
  await f.service.syncPolicy();
  f.policyReply = (req) => answer(req, true);
  await f.service.syncPolicy();
  f.restart = false;
  f.selection(false);
  const next = f.reboot();
  await next.syncPolicy();
  const callsBefore = f.calls.length;
  for (const check of [() => next.resume(earlier), () => next.setEnabled(earlier)]) {
    expect(await check()).toMatchObject({
      manualEnableRequired: true,
      policy: "allowed",
      observed: "disabled",
      phase: "done",
    });
    expect(f.calls).toHaveLength(callsBefore);
  }
  await next.setEnabled({ ...version, enabled: false, operationId: randomUUID() });
  await expect(next.setEnabled(earlier)).rejects.toThrow("stale-operation");
  expect(f.calls).toHaveLength(callsBefore);
  expect(
    await next.setEnabled({
      ...earlier,
      operationId: randomUUID(),
      enableEpoch: (await next.resolveManaged(f.packageName)).enableEpoch,
    }),
  ).toMatchObject({
    manualEnableRequired: false,
    observed: "running",
  });
});

test("an effective native selection alone cannot release the hold or erase a personal off preference", async () => {
  const f = await fixture(),
    version = f.publish();
  await f.service.install(version);
  await f.service.setEnabled({ ...version, enabled: false, operationId: randomUUID() });
  f.policyReply = (req) => answer(req, false);
  await f.service.syncPolicy();
  f.policyReply = (req) => answer(req, true);
  await f.service.syncPolicy();
  f.selection(true);
  f.override = true;
  const next = f.reboot();
  await next.syncPolicy();
  expect(await next.resolveManaged(f.packageName)).toMatchObject({
    manualEnableRequired: true,
    policy: "allowed",
    userEnabled: false,
    observed: "running",
  });
  f.override = false;
  await next.syncPolicy();
  expect(await next.resolveManaged(f.packageName)).toMatchObject({
    manualEnableRequired: true,
    userEnabled: false,
    observed: "disabled",
  });
});

test("a slow receipt cannot delay another bound stop or the next local sync and disposal aborts it", async () => {
  const a = await fixture(),
    b = await fixture({ root: a.root, workspaceId: a.workspaceId, packageName: "weekly-charts" });
  await a.service.install(a.publish());
  await b.service.install(b.publish());
  const both = a.reopen({
    listBundles: async () => [...(await a.manager.listBundles()), ...(await b.manager.listBundles())],
    listPlugins: async () => [...(await a.manager.listPlugins()), ...(await b.manager.listPlugins())],
    setBundleEnabled: (name, enabled) => (name === a.packageName ? a : b).manager.setBundleEnabled(name, enabled),
  });
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers(),
    life = new AbortController();
  let aborted = false,
    attempts = 0;
  const first = [a.resourceId, b.resourceId].sort()[0];
  a.beforeReceipt = async (r, signal) => {
    if (r.resourceId !== first) return;
    attempts++;
    signal?.addEventListener(
      "abort",
      () => {
        aborted = true;
        release.resolve();
      },
      { once: true },
    );
    entered.resolve();
    await release.promise;
  };
  a.policyReply = (req) => answer(req, false);
  const sync = both.syncPolicy(life.signal);
  try {
    await entered.promise;
    for (const f of [a, b])
      expect(await a.ledger.get(f.resourceId)).toMatchObject({ policy: "denied", observed: "disabled" });
    await Promise.race([
      sync,
      Bun.sleep(500).then(() => {
        throw Error("local sync waited for receipt");
      }),
    ]);
    a.policyReply = (req) => answer(req, true);
    await both.syncPolicy(life.signal);
    for (const f of [a, b])
      expect(await a.ledger.get(f.resourceId)).toMatchObject({
        policy: "allowed",
        observed: "disabled",
        manualEnableRequired: true,
      });
    expect(attempts).toBe(1);
    life.abort();
    expect(aborted).toBe(true);
  } finally {
    release.resolve();
    await sync;
  }
});

test("pending delivery coalesces superseded observations and eventually reports the latest durable generation", async () => {
  const f = await fixture(),
    entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  await f.service.install(f.publish());
  let allowed = false;
  f.policyReply = (req) => answer(req, allowed);
  f.beforeReceipt = async () => {
    entered.resolve();
    await release.promise;
  };
  await f.service.syncPolicy();
  await entered.promise;
  try {
    allowed = true;
    await f.service.syncPolicy();
    const superseded = (await f.ledger.get(f.resourceId)).generation;
    allowed = false;
    await f.service.syncPolicy();
    const latest = (await f.ledger.get(f.resourceId)).generation;
    expect(latest).toBeGreaterThan(superseded);
    release.resolve();
    expect(await f.lastReport()).toMatchObject({ generation: latest, policy: "denied", observed: "disabled" });
    expect(f.reports.map((r) => r.generation)).not.toContain(superseded);
  } finally {
    release.resolve();
  }
});

/** Restore eligibility without changing the held native selection. */
async function reauthorizedFixture() {
  const f = await fixture(),
    v = f.publish();
  await f.service.install(v);
  async function verdict(allowed) {
    f.policyReply = (req) => answer(req, allowed);
    await f.service.syncPolicy();
  }
  await verdict(false);
  await verdict(true);
  const current = () => f.service.resolveManaged(f.packageName);
  const start = async () => ({
    ...v,
    operationId: randomUUID(),
    enabled: true,
    enableEpoch: (await current()).enableEpoch,
  });
  return { f, v, verdict, current, start };
}
test.each([
  ["503", "replay"],
  ["503", "resume"],
  ["checking", "replay"],
  ["checking", "resume"],
])("a fresh enable interrupted at %s survives %s with its original operation epoch", async (point, retry) => {
  const { f, start } = await reauthorizedFixture(),
    b = await start();
  const original = f.ledger.save;
  if (point === "checking") {
    f.ledger.save = async (row) => {
      await original(row);
      if (row.phase === "checking") throw Error("simulated process exit");
    };
  } else
    f.beforeExact = () => {
      throw Object.assign(Error("temporary"), { status: 503 });
    };
  await expect(f.service.setEnabled(b)).rejects.toThrow();
  f.ledger.save = original;
  const before = [...f.calls];
  const boot = f.reboot();
  expect((await boot.observations())[0].resumeAction).toBeUndefined();
  const result =
    retry === "resume"
      ? await boot.resume({ resourceId: b.resourceId, operationId: b.operationId })
      : await boot.setEnabled(b);
  expect(result).toMatchObject({ operationId: b.operationId, observed: "running", manualEnableRequired: false });
  expect(f.calls).toEqual([...before, "on"]);
});
test("a later revocation invalidates an interrupted enable, including after another operation replaced it", async () => {
  const { f, v, start, verdict } = await reauthorizedFixture(),
    b = await start();
  f.beforeExact = () => {
    throw Object.assign(Error("temporary"), { status: 503 });
  };
  await expect(f.service.setEnabled(b)).rejects.toThrow();
  await verdict(false);
  await verdict(true);
  expect(await f.reboot().resume({ resourceId: b.resourceId, operationId: b.operationId })).toMatchObject({
    observed: "disabled",
    manualEnableRequired: true,
  });
  await f.service.setEnabled({ ...v, enabled: false, operationId: randomUUID() });
  const boot = f.reboot(),
    before = [...f.calls];
  await expect(boot.setEnabled(b)).rejects.toThrow("stale-operation");
  await expect(boot.setEnabled({ ...b, operationId: randomUUID() })).rejects.toThrow("stale-operation");
  expect(f.calls).toEqual(before);
  const d = await start();
  expect(d.enableEpoch).toBeGreaterThan(b.enableEpoch);
  expect(await boot.setEnabled(d)).toMatchObject({ observed: "running", manualEnableRequired: false });
});
test("held enable validates its bounded epoch and a missing legacy epoch cannot release the hold", async () => {
  const { f, current, start } = await reauthorizedFixture(),
    b = await start();
  for (const enableEpoch of [-1, 0.5, 2147483648, "1", null]) {
    await expect(f.service.setEnabled({ ...b, enableEpoch, operationId: randomUUID() })).rejects.toThrow(
      "invalid-request",
    );
  }
  await expect(f.service.setEnabled({ ...b, enableEpoch: undefined })).rejects.toThrow("stale-operation");
  f.beforeExact = () => {
    throw Object.assign(Error("temporary"), { status: 503 });
  };
  await expect(f.service.setEnabled(b)).rejects.toThrow("runtime-unavailable");
  const old = await f.ledger.get(f.resourceId);
  delete old.enableEpoch;
  delete old.operationEnableEpoch;
  delete old.holdAfterOperationId;
  await f.ledger.save(old);
  const before = [...f.calls];
  expect(await f.reboot().resume({ resourceId: b.resourceId, operationId: b.operationId })).toMatchObject({
    observed: "disabled",
    manualEnableRequired: true,
  });
  await expect(f.reboot().setEnabled({ ...b, operationId: randomUUID(), enableEpoch: undefined })).rejects.toThrow(
    "stale-operation",
  );
  expect(f.calls).toEqual(before);
  expect((await current()).enableEpoch).toBeGreaterThan(0);
  expect(await f.reboot().setEnabled(await start())).toMatchObject({
    observed: "running",
    manualEnableRequired: false,
  });
  await f.service.setEnabled({ ...b, operationId: randomUUID(), enabled: false, enableEpoch: undefined });
  await expect(f.service.setEnabled({ ...b, enableEpoch: undefined })).rejects.toThrow("stale-operation");
});

test("a member waiting on delivery releases the profile for another local operation", async () => {
  const f = await fixture(),
    initial = f.publish();
  await f.service.install(initial);
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const first = { ...initial, operationId: randomUUID(), enabled: false };
  f.beforeReceipt = async (row) => {
    if (row.operationId === first.operationId) {
      entered.resolve();
      await release.promise;
    }
  };
  const pending = f.service.setEnabled(first).catch((error) => error.code);
  try {
    await entered.promise;
    expect((await f.service.setEnabled({ ...initial, operationId: randomUUID(), enabled: true })).observed).toBe(
      "running",
    );
  } finally {
    release.resolve();
  }
  expect(await pending).toBe("stale-operation");
});

test("foreground receipt delivery preserves concurrent policy checkpoints for both managed bundles", async () => {
  const a = await fixture(),
    b = await fixture({ root: a.root, workspaceId: a.workspaceId, packageName: "monthly" });
  const v = a.publish();
  await a.service.install(v);
  await b.service.install(b.publish());
  const service = a.reopen({
    listBundles: async () => [...(await a.manager.listBundles()), ...(await b.manager.listBundles())],
    listPlugins: async () => [...(await a.manager.listPlugins()), ...(await b.manager.listPlugins())],
    setBundleEnabled: (name, enabled) => (name === a.packageName ? a : b).manager.setBundleEnabled(name, enabled),
  });
  const operationId = randomUUID(),
    entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  a.beforeReceipt = async (report) => {
    if (report.operationId === operationId && report.policy === "allowed" && !a.blocked) {
      a.blocked = true;
      entered.resolve();
      await release.promise;
    }
  };
  const pending = service.setEnabled({ ...v, operationId, enabled: false }).catch((error) => error.code);
  try {
    await entered.promise;
    a.policyReply = (req) => answer(req, false);
    await service.syncPolicy();
    for (const f of [a, b])
      expect(await a.ledger.get(f.resourceId)).toMatchObject({ observed: "disabled", policy: "denied" });
    a.policyReply = (req) => answer(req, true);
    await service.syncPolicy();
    for (const f of [a, b])
      expect(await a.ledger.get(f.resourceId)).toMatchObject({
        observed: "disabled",
        policy: "allowed",
        manualEnableRequired: true,
      });
  } finally {
    release.resolve();
  }
  expect(await pending).toBe("stale-operation");
});

for (const reason of ["archive-integrity", "native-failed"]) {
  test("confirmed install failure preserves the old operation on replay: " + reason, async () => {
    const f = await fixture(),
      target = f.publish();
    if (reason === "archive-integrity") f.download = "incomplete";
    else f.failEnable = ["1.0.0"];
    await expect(f.service.install(target)).rejects.toMatchObject({ code: reason, terminal: true });
    const failed = await f.ledger.get(target.resourceId);
    expect(failed).toMatchObject({ operationId: target.operationId, phase: "failed" });
    f.download = undefined;
    f.failEnable = [];
    await expect(f.reopen().install(target)).rejects.toMatchObject({ code: reason, terminal: true });
    expect((await f.ledger.get(target.resourceId)).generation).toBe(failed.generation);
    const operationId = randomUUID();
    expect(await f.service.install({ ...target, operationId })).toMatchObject({ operationId, phase: "done" });
  });
}

async function relinkedEnterprise() {
  const f = await fixture();
  const old = f.publish();
  await f.service.install(old);
  const archive = f.source().slice(5);
  f.personal(archive);
  const [report] = await f.service.observations();
  expect(report).toMatchObject({ ownership: "reconfirm", observed: "unknown", versionId: old.versionId });
  const input = { ...f.publish("1.2.2"), reconfirmIdentity: report.nativeIdentity };
  f.calls.length = 0;
  return { f, input, old, archive };
}

test("relinked enterprise archives require explicit confirmation, preserve the switch and become managed again", async () => {
  const { f, input } = await relinkedEnterprise();
  expect(await f.service.resolveManaged(f.packageName)).toBeNull();
  await expect(f.service.install({ ...input, reconfirmIdentity: undefined })).rejects.toThrow("personal-conflict");
  f.selection(false);
  await f.service.install(input);
  await f.service.install(input);
  expect(f.calls).toEqual(["remove", "install:1.2.2"]);
  expect(await f.service.resolveManaged(f.packageName)).toMatchObject({ versionId: input.versionId, userEnabled: false });
  expect((await f.service.observations())[0].ownership).toBe("managed");
  await expect(f.service.install({ ...input, reconfirmIdentity: undefined })).rejects.toThrow("operation-conflict");
});

test.each(["1.0.0", "0.9.9", "1.0.0+build", "invalid"])("reconfirmation rejects non-upgrade %s", async version => {
  const { f, input } = await relinkedEnterprise();
  await expect(f.service.install({ ...input, ...f.publish(version) })).rejects.toThrow("local-changed");
  expect(f.calls).toEqual([]);
});

test.each(["reinstall", "denied", "corrupt", "retired", "personal"])("reconfirmation leaves the old installation alone on %s", async reason => {
  const { f, input, archive } = await relinkedEnterprise();
  if (reason === "corrupt") await writeFile(archive, "bad");
  if (reason === "retired") await f.ledger.retire((await f.ledger.get(f.resourceId)).active.archiveId);
  if (reason === "personal") {
    f.personal();
    const [report] = await f.service.observations();
    expect(report.ownership).toBe("unmatched");
    input.reconfirmIdentity = report.nativeIdentity;
  }
  f.beforeExact = () => {
    f.beforeExact = () => {
      if (reason === "reinstall") f.personal(archive);
      if (reason === "denied") f.denied = input.versionId;
    };
  };
  await expect(f.service.install(input)).rejects.toThrow();
  expect(f.calls).toEqual([]);
  expect(await f.service.resolveManaged(f.packageName)).toBeNull();
});

test("a confirmed enterprise upgrade recovers the authorized previous archive after activation failure", async () => {
  const { f, input, old } = await relinkedEnterprise();
  f.failEnable = ["1.2.2"];
  await expect(f.service.install(input)).rejects.toThrow("restored");
  expect(await f.service.resolveManaged(f.packageName)).toMatchObject({ versionId: old.versionId, observed: "running" });
});

test("confirmed enterprise upgrade resumes a lost removal receipt without removing twice", async () => {
  const { f, input } = await relinkedEnterprise();
  f.lostRemove = true;
  await expect(f.service.install(input)).rejects.toThrow("outcome-unknown");
  const host = f.reboot();
  expect((await host.observations())[0]).toMatchObject({ resumable: true, resumeAction: "update" });
  expect(await host.resume({ resourceId: f.resourceId, operationId: input.operationId })).toMatchObject({ phase: "done" });
  expect(f.calls).toEqual(["off", "remove", "install:1.2.2", "on"]);
});

test("untrusted native warnings and diagnostic text cannot enter new ledger receipts", async () => {
  const f = await fixture(), v = f.publish();
  await f.service.install(v);
  f.manager.setBundleEnabled = async () => ({
    application: "restart-required", restartReason: "private-path", warnings: ["DO_NOT_ECHO", "/opt/private"],
    error: { code: "DO_NOT_ECHO", diagnostic: "DO_NOT_ECHO" },
  });
  const result = await f.service.setEnabled({ ...v, operationId: randomUUID(), enabled: false });
  expect(result.native).toEqual({ application: "restart-required", restartReason: "native-warning",
    warnings: ["native-warning", "native-warning"], error: "operation-error" });
  expect(JSON.stringify(await f.ledger.get(v.resourceId))).not.toContain("DO_NOT_ECHO");
});
