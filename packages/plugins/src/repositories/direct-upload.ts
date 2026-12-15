import { and, eq, gt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pluginArtifact, pluginSubmission } from "../../db/schema";
import type { PluginArchiveInspection } from "../../contracts";
import { SubmissionError } from "../services/submission-types";

/** Staged console uploads never create submission rows or workbench credentials. */
export function directUploadRepository(db: PostgresJsDatabase) {
  return {
    async checkPending(packageName: string) {
      const [pending] = await db.select({ id: pluginSubmission.id }).from(pluginSubmission)
        .where(and(eq(pluginSubmission.packageName, packageName), eq(pluginSubmission.status, "pending"))).limit(1);
      if (pending) throw new SubmissionError(409, "submission-conflict");
    },
    async reserve(row: typeof pluginArtifact.$inferInsert) {
      await db.insert(pluginArtifact).values({ ...row, sourceKind: "console" });
    },
    async inspected(id: string, inspection: PluginArchiveInspection) {
      const [saved] = await db.update(pluginArtifact).set({ inspection, updatedAt: new Date() }).where(and(
        eq(pluginArtifact.id, id), eq(pluginArtifact.sourceKind, "console"), eq(pluginArtifact.status, "uploading"),
        gt(pluginArtifact.expiresAt, sql`clock_timestamp()`),
      )).returning({ id: pluginArtifact.id });
      if (!saved) throw new SubmissionError(410, "upload-expired");
    },
    async lock(id: string, uploaderId: string) {
      const [row] = await db.select().from(pluginArtifact).where(and(eq(pluginArtifact.id, id),
        eq(pluginArtifact.sourceKind, "console"), eq(pluginArtifact.uploaderId, uploaderId))).for("update");
      if (!row) throw new SubmissionError(404, "upload-not-found");
      return row;
    },
    async complete(id: string, name: string, notes: string) {
      const [saved] = await db.update(pluginArtifact).set({
        status: "ready", submissionName: name, submissionNotes: notes, updatedAt: new Date(),
        sha256: sql`${pluginArtifact.expectedSha256}`, size: sql`${pluginArtifact.expectedSize}`,
      }).where(and(eq(pluginArtifact.id, id), eq(pluginArtifact.status, "uploading"),
        gt(pluginArtifact.expiresAt, sql`clock_timestamp()`))).returning({ id: pluginArtifact.id });
      if (!saved) throw new SubmissionError(410, "upload-expired");
    },
  };
}
