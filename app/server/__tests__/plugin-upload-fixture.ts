import { createHash } from "node:crypto";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import type { PluginDependency } from "@mothership/plugins/contracts";

/** Builds an actual upload accepted by the fixed DSH archive inspector. */
export const fixtureBundle = async (description = "Test upload", version = "1.0.0", dependencies?: PluginDependency[]) => {
  const packageName = "@example/test-upload";
  const archive = new Bun.Archive(
    {
      "package/package.json": JSON.stringify({
        name: packageName,
        version,
        type: "module",
        main: "host.mjs",
        description,
        ...(dependencies ? { mothership: { dependencies } } : {}),
        engines: { dsh: pluginCompatibility.dshVersion },
        dsh: { bundle: { patch: "patch.yml" } },
      }),
      "package/host.mjs": "export function apply() {}",
      "package/patch.yml": JSON.stringify([{ insert: [{ id: "test-upload", name: packageName }] }]),
    },
    { compress: "gzip" },
  );
  const bytes = new Uint8Array(await (await archive.blob()).arrayBuffer());
  const input = {
    packageName,
    packageVersion: version,
    resourceId: null,
    name: "Frozen name",
    notes: "Frozen notes",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    idempotencyKey: crypto.randomUUID(),
  };
  return { bytes, input };
};

/** Uses the production composition boundary for end-to-end storage/review/grant tests. */
export async function fixtureComposedBundle(description = "Test upload", version = "1.0.0") {
  const { composePluginBundle } = await import("@mothership/plugins/composition");
  const sources = await Promise.all(["reader", "risk"].map(async id => {
    const name = "@example/" + id;
    const archive = new Bun.Archive({
      "package/package.json": JSON.stringify({ name, version: "1.0.0", type: "module", main: "host.mjs", engines: { dsh: pluginCompatibility.dshVersion }, dsh: { bundle: { patch: "patch.yml" } } }),
      "package/host.mjs": "export function apply() {}",
      "package/patch.yml": JSON.stringify([{ insert: [{ id, name }] }]),
    }, { compress: "gzip" });
    return { projectId: "workspace/" + id, bytes: new Uint8Array(await (await archive.blob()).arrayBuffer()) };
  }));
  const { bytes, preview } = await composePluginBundle({ target: { packageName: "@example/test-upload", packageVersion: version, description }, sources }, { compatibility: pluginCompatibility, dshVersion: pluginCompatibility.dshVersion });
  return { bytes, input: { packageName: preview.packageName, packageVersion: version, resourceId: null, name: "Frozen name", notes: "Frozen notes", sha256: preview.sha256, size: preview.size, idempotencyKey: crypto.randomUUID() } };
}
