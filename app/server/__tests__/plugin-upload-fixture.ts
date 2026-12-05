import { createHash } from "node:crypto";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";

/** Builds an actual upload accepted by the fixed DSH archive inspector. */
export const fixtureBundle = async (description = "Test upload", version = "1.0.0") => {
  const packageName = "@example/test-upload";
  const archive = new Bun.Archive(
    {
      "package/package.json": JSON.stringify({
        name: packageName,
        version,
        type: "module",
        main: "host.mjs",
        description,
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
