import { lstat } from "node:fs/promises";
import { join, normalize, sep } from "node:path";
import { inspectPluginArchive, PatchRows, validName, validVersion } from "@mothership/plugins/inspection";
import { pluginCompatibility } from "../../plugin-compatibility.ts";
import { bytesOf } from "../plugin-installer.mjs";
import { validDigest, validId } from "../plugin-ledger.mjs";

const changed = () => {
  throw Object.assign(Error("source-changed"), { code: "APP_EXPORT_SOURCE_CHANGED" });
};
const reserved = new Set(pluginCompatibility.reservedPackages);

export function createSources({ pack, installed, profile, ledger, runtime }) {
  // Treat even a detached or unconfirmed managed source as managed. Never repack it as a personal plugin.
  async function inventory(signal) {
    const [bundles, rows] = await Promise.all([installed(), ledger.list()]);
    const result = [];
    let context;
    const client = runtime(signal);
    for (const pkg of bundles) {
      signal.throwIfAborted();
      if (
        !pkg.installed ||
        pkg.official ||
        pkg.readOnlyReason ||
        pkg.availability !== "profile" ||
        !pkg.source ||
        !validName(pkg.name) ||
        reserved.has(pkg.name)
      )
        continue;
      const { name, version, enabled } = pkg;
      const row = rows.find((r) => [r.active, r.previous, r.target].some((item) => item?.packageName === name));
      const localPath = pkg.source.startsWith("file:") && normalize(pkg.source.slice(5));
      const managed = localPath && localPath.startsWith(join(ledger.home, "mothership", "plugins") + sep);
      if (managed || row) {
        const item = row?.active;
        if (
          !item ||
          row.target ||
          row.policy !== "allowed" ||
          !validId(item.archiveId) ||
          !validId(item.versionId) ||
          !validDigest(item.sha256) ||
          item.packageName !== name ||
          item.packageVersion !== version ||
          pkg.source !== "file:" + ledger.source(item.archiveId) ||
          pkg.error
        )
          continue;
        try {
          context ??= await client.context();
          if (
            context.workspaceId !== row.workspaceId ||
            (client.instanceId && client.instanceId !== context.instanceId) ||
            (await ledger.retired(item.archiveId))
          )
            continue;
          const link = await lstat(join(profile, "node_modules", name), { bigint: true });
          if ([link.dev, link.ino, link.birthtimeNs].join("/") !== item.identity) continue;
          const exact = await client.exact(row.resourceId, item.versionId);
          if (
            exact.resourceId !== row.resourceId ||
            exact.versionId !== item.versionId ||
            exact.definition?.sha256 !== item.sha256 ||
            exact.definition.size !== item.size ||
            (await ledger.get(row.resourceId))?.generation !== row.generation
          )
            continue;
        } catch {
          signal.throwIfAborted();
          continue;
        }
        result.push({
          pkg: { name, version, enabled, source: "enterprise", resourceId: row.resourceId, versionId: item.versionId },
          item,
        });
      } else {
        const source = /^(?:file|link):/.test(pkg.source)
          ? "local"
          : pkg.update === "git" || /^(?:git|github:|gitlab:|bitbucket:)/.test(pkg.source)
            ? "git"
            : "npm";
        result.push({ pkg: { name, version, enabled, source, unavailable: !!pkg.error || !validVersion(version) } });
      }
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
