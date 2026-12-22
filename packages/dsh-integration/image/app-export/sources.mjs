import { lstat, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { inspectPluginArchive, PatchRows, validName, validVersion } from "@mothership/plugins/inspection";
import { pluginCompatibility } from "../../plugin-compatibility.ts";
import { bytesOf } from "../plugin-installer.mjs";
import { validDigest, validId } from "../plugin-ledger.mjs";

const changed = () => {
  throw Object.assign(Error("source-changed"), { code: "APP_EXPORT_SOURCE_CHANGED" });
};
const reserved = new Set(pluginCompatibility.reservedPackages);

export function createSources({ pack, installed, profile, ledger, runtime }) {
  const managedRoot = join(ledger.home, "mothership", "plugins") + sep;
  async function identity(name) {
    const stat = await lstat(join(profile, "node_modules", name), { bigint: true });
    return [stat.dev, stat.ino, stat.birthtimeNs].join("/");
  }

  async function inventory(signal) {
    const [bundles, rows] = await Promise.all([installed(), ledger.list()]);
    // The workspace itself may be reached via an alias (such as /var on macOS).
    const canonicalRoot = (await realpath(managedRoot)) + sep;
    const client = runtime(signal);
    let context;

    async function inspect(pkg) {
      const { name, version, enabled } = pkg;
      const path = /^(?:file|link):/.test(pkg.source) && resolve(profile, pkg.source.slice(5));
      const original = path && (await realpath(path).catch(() => null));
      const managed = path && (path.startsWith(managedRoot) || original?.startsWith(canonicalRoot));
      const source = managed
        ? "enterprise"
        : path
          ? "local"
          : !pkg.source
            ? "unknown"
            : pkg.update === "git" || /^(?:git|github:|gitlab:|bitbucket:)/.test(pkg.source)
              ? "git"
              : "npm";
      const info = { name, version, enabled, source };
      const block = (reason) => ({ pkg: { ...info, unavailable: true, reason } });
      if (pkg.availability !== "profile") return block("outsideProfile");
      if (pkg.readOnlyReason) return block("readOnly");
      if (!pkg.source) return block("missingSource");
      if (!validName(name)) return block("invalidName");
      if (!validVersion(version)) return block("invalidVersion");
      if (pkg.error) return block("loadFailed");

      const row = rows.find((r) => [r.active, r.previous, r.target].some((item) => item?.packageName === name));
      if (row?.target) return block("transition");
      if (!managed) {
        // A separate native installation can leave a same-name enterprise receipt behind.
        // A relabelled managed installation, including an alias of its archive, stays blocked.
        if (row) {
          const items = [row.active, row.previous].filter((item) => item?.packageName === name);
          const current = await identity(name).catch(() => null);
          if (!current || (path && !original) || items.some((item) => !item.identity || item.identity === current))
            return block("managedMismatch");
        }
        return { pkg: { ...info, unavailable: false } };
      }

      const item = row?.active;
      if (
        !item ||
        !validId(item.archiveId) ||
        !validId(item.versionId) ||
        !validDigest(item.sha256) ||
        item.packageName !== name ||
        item.packageVersion !== version ||
        pkg.source !== "file:" + ledger.source(item.archiveId)
      )
        return block("managedMismatch");
      if (row.policy !== "allowed") return block("denied");
      try {
        context ??= await client.context();
        if (
          context.workspaceId !== row.workspaceId ||
          (client.instanceId && client.instanceId !== context.instanceId) ||
          (await ledger.retired(item.archiveId)) ||
          (await identity(name)) !== item.identity
        )
          return block("managedMismatch");
        const exact = await client.exact(row.resourceId, item.versionId);
        if (
          exact.resourceId !== row.resourceId ||
          exact.versionId !== item.versionId ||
          exact.definition?.sha256 !== item.sha256 ||
          exact.definition.size !== item.size ||
          (await ledger.get(row.resourceId))?.generation !== row.generation
        )
          return block("managedMismatch");
        return { pkg: { ...info, resourceId: row.resourceId, versionId: item.versionId }, item };
      } catch (error) {
        signal.throwIfAborted();
        return block(error?.status === 403 || error?.code === "version-unavailable" ? "denied" : "verificationFailed");
      }
    }

    const result = [];
    for (const pkg of bundles) {
      signal.throwIfAborted();
      if (!pkg.installed || pkg.official || reserved.has(pkg.name)) continue;
      result.push(await inspect(pkg));
    }
    return result;
  }

  async function enterprise(pkg, item, signal, applicationRows) {
    const limits = await pack.limits(signal);
    if (item.size > limits.compressedBytes) throw Object.assign(Error("archive-limit"), { code: "archive-limit" });
    const bytes = await ledger.readArchive(item).catch(async () => {
      const response = await runtime(signal).download(pkg.resourceId, pkg.versionId);
      return bytesOf(response, item.size);
    });
    const { definition: preview } = await inspectPluginArchive(
      bytes,
      {
        limits,
        signal,
        compatibility: pluginCompatibility,
        dshVersion: pluginCompatibility.dshVersion,
      },
      applicationRows,
    );
    if (preview.sha256 !== item.sha256) changed();
    return { bytes, preview };
  }

  return {
    projects: async (signal) => (await inventory(signal)).map((row) => row.pkg),
    /** Keep native order. Stream one verified artifact at a time to the caller's private preview directory. */
    async freeze(selected, signal, accept) {
      const entries = (await inventory(signal)).filter(({ pkg }) => selected.includes(pkg.name));
      if (entries.length !== selected.length || entries.some(({ pkg }) => pkg.unavailable)) changed();
      const applicationRows = new PatchRows(pluginCompatibility);
      for (const { pkg, item } of entries) {
        signal.throwIfAborted();
        const { name, version, source } = pkg;
        try {
          const { bytes, preview } = item
            ? await enterprise(pkg, item, signal, applicationRows)
            : await pack.freeze("installed/" + name, signal, applicationRows);
          if (preview.packageName !== name || preview.packageVersion !== version) changed();
          const plugin = { name, version, source, size: bytes.length, sha256: preview.sha256 };
          if (item) Object.assign(plugin, { resourceId: pkg.resourceId, versionId: pkg.versionId });
          await accept({ plugin, bytes, dependencies: preview.dependencies, enabled: pkg.enabled });
        } catch (error) {
          throw Object.assign(error, { packageName: name });
        }
      }
    },
  };
}
