import { createHash } from "node:crypto";
import type { ExportInput } from "./export-input";

type Application = Omit<ExportInput, "plugins"> & {
  plugins: readonly Pick<ExportInput["plugins"][number], "name" | "version" | "sha256">[];
};

function slug(value: string, limit: number) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, limit).replace(/^-|-$/g, "") || "app";
}

/** Shared basename for the download, USTAR root and default Compose project. */
export function exportDirectoryName(app: Application) {
  // Hash just the delivered content in a fixed order. PostgreSQL jsonb reorders keys,
  // and the workbench and verifier have different source metadata for the same bytes.
  const fields = [
    app.name, app.version, app.description, app.formatVersion, app.buildVersion,
    app.templateVersion, app.templateSha256, app.appearanceSha256, app.brandSha256, app.patchSha256,
    app.nodeVersion, app.dshVersion, app.pnpmVersion,
    app.plugins.map(({ name, version, sha256 }) => [name, version, sha256]),
  ];
  const suffix = createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, 16);
  return `${slug(app.name, 25)}-${slug(app.version, 20)}-${suffix}`;
}
