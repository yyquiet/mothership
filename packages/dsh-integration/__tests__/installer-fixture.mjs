import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Isolated manager with per-package identity, recoverable native outcomes and a real private Host ledger. */
export async function installerFixture(root, options = {}) {
  const { createLedger } = await import("../image/plugin-ledger.mjs");
  const { createInstaller } = await import("../image/plugin-installer.mjs");
  const ledger = createLedger(root);
  const workspaceId = options.workspaceId ?? randomUUID(),
    resourceId = randomUUID(),
    packageName = options.packageName ?? "weekly-report";
  const publications = new Map(),
    calls = [],
    reports = [];
  let bundle,
    received = Promise.withResolvers(),
    linkId = 0;
  const f = {
    calls,
    reports,
    ledger,
    root,
    workspaceId,
    resourceId,
    packageName,
    async lastReport() {
      const { generation } = await ledger.get(resourceId);
      while (!reports.some((report) => report.resourceId === resourceId && report.generation === generation))
        await received.promise;
      return reports.findLast((report) => report.resourceId === resourceId && report.generation === generation);
    },
    personal(source = "/personal.tgz", version = "1.0.0") {
      linkId++;
      bundle = {
        name: packageName,
        version,
        installed: true,
        availability: "profile",
        enabled: true,
        source: "file:" + source,
        rows: [{ entryId: "entry", moduleName: packageName }],
      };
    },
    selection(enabled) {
      bundle.enabled = enabled;
      bundle.rows = enabled ? [{ entryId: "entry", moduleName: packageName }] : [];
    },
    source() {
      return bundle?.source;
    },
    publish(version = "1.0.0") {
      const versionId = randomUUID(),
        bytes = Buffer.from("archive-" + version),
        sha256 = digest(bytes);
      publications.set(versionId, {
        resourceId,
        versionId,
        current: true,
        definition: { packageName, packageVersion: version, size: bytes.length, sha256 },
        bytes,
      });
      return { resourceId, versionId, sha256, operationId: randomUUID() };
    },
  };
  const runtime = {
    context: async () => {
      if (f.contextError) throw f.contextError;
      return { workspaceId, instanceId: f.instanceId };
    },
    instanceId: (f.instanceId = randomUUID()),
    policy: (req) => f.policyReply(req),
    ...(options.required && { required: async () => ({ workspaceId, instanceId: f.instanceId, items: f.required ? [{
      ...f.required, name: "周报助手", packageVersion: publications.get(f.required.versionId).definition.packageVersion,
    }] : [] }) }),
    binding: "fixture-binding",
    exact: async (id, version) => {
      if (f.beforeExact) {
        const hook = f.beforeExact;
        f.beforeExact = null;
        await hook(id, version);
      }
      if (f.denied === version || f.withdrawn?.has(version))
        throw Object.assign(Error("denied"), { status: 404, code: "version-unavailable" });
      return { ...publications.get(version), forceInstall: f.required?.versionId === version };
    },
    download: async (id, version) => options.download?.(id, version) ?? new Response(f.download ?? publications.get(version).bytes),
    receipt: async (report, signal) => {
      reports.push(report);
      received.resolve();
      received = Promise.withResolvers();
      if (f.beforeReceipt) await f.beforeReceipt(report, signal);
      if (f.loseReceipt) {
        f.loseReceipt = false;
        throw Error("lost platform receipt");
      }
      return { ...report, workspaceId, source: "workspace-report", ...f.receiptOverride };
    },
  };
  const manager = {
    listPlugins: async () =>
      bundle?.rows.map((r) => ({ ...r, moduleName: f.packageName, fiberPhase: f.fiberPhase ?? "active" })) ?? [],
    listBundles: async () => (bundle ? [structuredClone(bundle)] : []),
    async installBundle(path, options) {
      calls.push("install:" + options.expected.version);
      assert.equal(digest(await readFile(path)), digest(Buffer.from("archive-" + options.expected.version)));
      assert.equal(options.enabled, false);
      if (f.lock) throw Error("timeout acquiring lock");
      linkId++;
      bundle = {
        name: packageName,
        version: options.expected.version,
        installed: true,
        availability: "profile",
        source: "file:" + path,
        enabled: false,
        rows: [],
      };
      if (f.afterInstall) f.afterInstall(options.expected.version);
      if (f.lost) {
        f.lost = false;
        throw Error("lost reply");
      }
      return { application: "applied", warnings: [] };
    },
    async setBundleEnabled(name, enabled) {
      calls.push(enabled ? "on" : "off");
      if (!enabled && f.override) return { application: "overridden", warnings: [] };
      if (enabled && f.failEnable?.includes(bundle.version))
        return { application: "failed", error: { code: "operation-error", diagnostic: "private diagnostic" } };
      if (f.restart) {
        bundle.enabled = enabled;
        return { application: "restart-required", restartReason: "no-hmr", warnings: ["existing-row"] };
      }
      f.selection(enabled);
      return { application: "applied", warnings: [] };
    },
    async removeBundle() {
      calls.push("remove");
      bundle = undefined;
      if (f.lostRemove) {
        f.lostRemove = false;
        throw Error("lost remove receipt");
      }
      return { application: "applied" };
    },
  };
  f.manager = manager;
  f.reopen = (inventory = manager) =>
    createInstaller({ ledger, manager: inventory, runtime, fingerprint: async () => String(linkId) });
  f.reboot = () =>
    createInstaller({ ledger, manager, runtime, fingerprint: async () => String(linkId), bootId: randomUUID() });
  f.service = f.reopen();
  return f;
}
