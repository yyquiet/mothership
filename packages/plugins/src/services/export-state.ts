import type { AppExportSummary } from "../../contracts";
import { wireCode } from "@mothership/api/contracts";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ObjectStore } from "@mothership/oss";
import { exportRepository, type ExportRepository, type ExportRow } from "../repositories/app-exports";
import type { ArchiveLimits, PluginCompatibility } from "./inspection-types";
import { retentionMs, exportLimits, quotaBytes } from "./export-input";
import { exportAccess, type ExportAccessOptions } from "./export-access";
import { unavailable } from "./export-transfer";
import type { SubmissionError } from "./submission-types";

export type ExportOptions = ExportAccessOptions & {
  db: PostgresJsDatabase;
  objectStore: ObjectStore | null;
  compatibility: PluginCompatibility;
  limits: ArchiveLimits;
};
export function exportState(options: ExportOptions) {
  return {
    ...options,
    repo: exportRepository(options.db),
    ...exportAccess(options),
    transaction: <T>(fn: (repo: ExportRepository) => Promise<T>) =>
      options.db.transaction((tx) => fn(exportRepository(tx))),
    storage() {
      if (!options.objectStore) throw unavailable();
      return options.objectStore;
    },
  };
}
export type ExportState = ReturnType<typeof exportState>;

export function job(row: ExportRow): AppExportSummary {
  const {
    id,
    input: { name, version, description, plugins },
    status,
    size,
    sha256,
    expiresAt,
    createdAt,
    errorCode,
    errorParams,
    requestId,
  } = row;
  return {
    id,
    name,
    version,
    description,
    pluginNames: plugins.map((p) => p.name),
    status,
    size,
    sha256,
    expiresAt: expiresAt?.toISOString() ?? null,
    createdAt: createdAt.toISOString(),
    errorCode,
    errorParams,
    requestId,
  };
}
export const active = (row: ExportRow) => ["building", "uploading", "verifying"].includes(row.status);
export const leased = (row: ExportRow) => row.leaseUntil && row.leaseUntil.getTime() > Date.now();
export const release = { leaseUntil: null, leaseId: null };
export const finish = (code?: SubmissionError["code"], requestId?: string) => ({
  status: code ? ("failed" as const) : ("cancelled" as const),
  expiresAt: new Date(Date.now() + retentionMs),
  errorCode: code ? wireCode(code) : null,
  requestId,
  cleaned: false,
  errorParams:
    code === "APP_EXPORT_SIZE_LIMIT"
      ? { maxBytes: exportLimits.maxBytes }
      : code === "APP_EXPORT_QUOTA_EXCEEDED"
        ? { maxBytes: quotaBytes }
        : null,
});
export const objectPrefix = (id: string, attempt: string) => `app-exports/${id}/${attempt}/`;
export const partKey = (row: ExportRow, index: number) => objectPrefix(row.id, row.attempt) + "parts/" + index;
