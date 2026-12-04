import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pluginArtifact, pluginMaintainer, pluginOperation, pluginSubmission } from "../../db/schema";
import { SubmissionError } from "../services/submission-types";
import { presentSubmission } from "./submissions";

/** Persists review decisions on the caller's publication transaction connection. */
export function reviewRepository(db: PostgresJsDatabase) {
  return {
    async lockSubmission(id: string) {
      const [row] = await db.select().from(pluginSubmission).where(eq(pluginSubmission.id, id)).for("update");
      if (!row) throw new SubmissionError(404, "submission-not-found");
      return presentSubmission(row);
    },
    async lockArtifact(id: string) {
      const [row] = await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id)).for("share");
      return row;
    },
    async claimName(resourceId: string, packageName: string, userId: string) {
      const rows = await db
        .insert(pluginMaintainer)
        .values({ resourceId, packageName, userId })
        .onConflictDoNothing()
        .returning({ id: pluginMaintainer.id });
      if (!rows.length) throw new SubmissionError(409, "package-already-registered");
    },
    async markPublished(id: string, resourceId: string, versionId: string, reviewerId: string) {
      await db
        .update(pluginSubmission)
        .set({
          status: "published",
          resourceId,
          publishedVersionId: versionId,
          reviewerId,
          revision: sql`${pluginSubmission.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(pluginSubmission.id, id));
    },
    async markRejected(id: string, reason: string, reviewerId: string) {
      const [row] = await db
        .update(pluginSubmission)
        .set({
          status: "rejected",
          reason,
          reviewerId,
          revision: sql`${pluginSubmission.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(pluginSubmission.id, id))
        .returning();
      return presentSubmission(row!);
    },
    async operation(operationId: string) {
      const [row] = await db.select().from(pluginOperation).where(eq(pluginOperation.operationId, operationId));
      return row;
    },
    async record(operation: typeof pluginOperation.$inferInsert) {
      const rows = await db
        .insert(pluginOperation)
        .values(operation)
        .onConflictDoNothing({ target: pluginOperation.operationId })
        .returning({ id: pluginOperation.id });
      if (!rows.length) throw new SubmissionError(409, "operation-conflict");
    },
  };
}
