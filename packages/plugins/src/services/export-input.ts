import { createHash } from "node:crypto";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginWorkspaceIdentity } from "../../contracts";
import type { ArchiveLimits } from "./inspection-types";
import { validName, validVersion } from "./package-index";
import { SubmissionError, validText } from "./submission-types";

// Bump when archive validation or cross-Bundle inspection semantics change.
const inspectionRulesVersion = 1;
export const exportLimits = Object.freeze({ maxBundles: 50, maxBytes: 500 * 1024 ** 2, partBytes: 128 * 1024 ** 2 });
export const quotaBytes = 2 * 1024 ** 3;
export const buildingMs = 10 * 60_000;
export const retentionMs = 24 * 60 * 60_000;
export const sha256Pattern = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export interface StandaloneDescriptor {
  formatVersion: number;
  templateVersion: string;
  templateSha256: string;
  appearanceSha256: string;
  brandSha256: string;
  patchSha256: string;
  nodeVersion: string;
  dshVersion: string;
  pnpmVersion: string;
  buildVersion: string;
}

export interface ExportInput extends StandaloneDescriptor {
  name: string;
  version: string;
  description: string;
  plugins: {
    name: string;
    version: string;
    sha256: string;
    size: number;
    source: "local" | "npm" | "git" | "enterprise";
    resourceId?: string;
    versionId?: string;
  }[];
}
export type ExportRequest = {
  previewId: string;
  input: ExportInput;
  confirmedEnterprise: boolean;
};
export type AppExportScope = Omit<PluginWorkspaceIdentity, "instanceId"> & {
  generation: string;
  workspaceKind: "cloud" | "local";
};
export interface AppExportContext {
  identity: AppExportScope & { instanceId?: string };
  verify(tx?: PostgresJsDatabase): Promise<boolean>;
  issueProof?(id: string): string | null;
  releaseProof?(proofId: string): void;
  requestId: string;
}
export type AppExportRuntime = { identity: PluginWorkspaceIdentity; token: string; requestId: string };
/** The app owns workbench identity, current branding and the versioned deployment format. */
export interface AppExportDependencies {
  verifyWorkspace(scope: AppExportScope, tx: PostgresJsDatabase): Promise<boolean>;
  descriptor(): Promise<StandaloneDescriptor>;
  verifyArchive(
    arg: Pick<ExportInput, "name" | "version" | "description"> & {
      plugins: { name: string; version: string; sha256: string }[];
      source: ReadableStream<Uint8Array>;
      inspect(bytes: Buffer, index: number): Promise<void>;
      maxBundleBytes: number;
      signal: AbortSignal;
    },
  ): Promise<{ bytes: number; artifactSha256: string }>;
}

function invalid(): never {
  throw new SubmissionError(422, "validation-failed");
}
export function checkRequest(value: ExportRequest) {
  if (
    !value ||
    Object.keys(value).some((key) => !["previewId", "input", "confirmedEnterprise"].includes(key)) ||
    typeof value.previewId !== "string" ||
    !uuid.test(value.previewId) ||
    typeof value.confirmedEnterprise !== "boolean"
  )
    invalid();
}

/** Only the allowlisted, confirmed fields contribute to reuse. Postgres jsonb may reorder object keys. */
export function normalizeExport(
  value: ExportInput,
  descriptor: StandaloneDescriptor,
  confirmed: boolean,
  limits: ArchiveLimits,
) {
  if (
    !value ||
    Object.keys(value).some(
      (key) => !Object.hasOwn(descriptor, key) && !["name", "version", "description", "plugins"].includes(key),
    ) ||
    !Array.isArray(value.plugins) ||
    !value.plugins.length ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    !validText(value.name, 120) ||
    !validVersion(value.version) ||
    typeof value.description !== "string" ||
    !validText(value.description, 2000)
  )
    invalid();
  if (value.plugins.length > exportLimits.maxBundles)
    throw new SubmissionError(422, "APP_EXPORT_BUNDLE_LIMIT", undefined, undefined, { limit: exportLimits.maxBundles });
  const names = new Set<string>();
  const plugins = value.plugins.map((p) => {
    if (
      !p ||
      Object.keys(p).some(
        (key) => !["name", "version", "size", "sha256", "source", "resourceId", "versionId"].includes(key),
      ) ||
      !validName(p.name) ||
      !validVersion(p.version) ||
      typeof p.sha256 !== "string" ||
      !sha256Pattern.test(p.sha256) ||
      !Number.isSafeInteger(p.size) ||
      p.size < 1 ||
      names.has(p.name) ||
      !["local", "npm", "git", "enterprise"].includes(p.source)
    )
      invalid();
    if (p.size > limits.compressedBytes) throw new SubmissionError(422, "archive-limit");
    names.add(p.name);
    const { name, version, sha256, size, source, resourceId, versionId } = p;
    const bundle = { name, version, sha256, size, source };
    if (source === "enterprise") {
      if (
        !confirmed ||
        typeof resourceId !== "string" ||
        !uuid.test(resourceId) ||
        typeof versionId !== "string" ||
        !uuid.test(versionId)
      )
        invalid();
      return { ...bundle, resourceId: resourceId.toLowerCase(), versionId: versionId.toLowerCase() };
    }
    if (resourceId !== undefined || versionId !== undefined) invalid();
    return bundle;
  });
  const fields = (Object.keys(descriptor) as (keyof StandaloneDescriptor)[]).sort();
  if (fields.some((key) => descriptor[key] !== value[key])) throw new SubmissionError(409, "APP_EXPORT_SOURCE_CHANGED");
  const input: ExportInput = {
    ...descriptor,
    name: value.name.trim(),
    version: value.version,
    description: value.description.trim(),
    plugins,
  };
  const contentHash = createHash("sha256")
    .update(
      JSON.stringify([
        "app-export/v2",
        inspectionRulesVersion,
        [limits.compressedBytes, limits.unpackedBytes, limits.fileBytes, limits.files],
        fields.map((key) => [key, descriptor[key]]),
        input.name,
        input.version,
        input.description,
        plugins,
      ]),
    )
    .digest("hex");
  return { input, contentHash };
}
