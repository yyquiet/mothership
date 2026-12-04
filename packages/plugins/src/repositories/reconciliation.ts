import { systemPublicationTransaction } from "@mothership/publications";
import type { ObjectStoreError } from "@mothership/oss";
import { and, asc, eq, exists, gt, inArray, lt, lte, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  pluginArtifact as artifact,
  pluginOperation as operation,
  pluginSubmission as submission,
} from "../../db/schema";
import type { PluginDefinition } from "../../contracts";
import { canCollectArtifact, incompleteRetention, submissionRetention } from "../services/reconciliation";

const kind = "plugin-artifact-delete";
const lease = 5 * 60_000;

/** The attempt generation fences late acknowledgements across workers and process restarts. */
export type DeletionClaim = { artifactId: string; objectKey: string; operationId: string; generation: number };

/** Coordinates the publication owner and frozen submissions before granting an exact-key deletion. */
export function reconciliationRepository(
  db: PostgresJsDatabase,
  storedDefinitions: (connection: PostgresJsDatabase) => Promise<PluginDefinition[]>,
) {
  // This is only a shortlist. References are read again after locking each artifact against freeze.
  function candidatesWhere(connection: PostgresJsDatabase, now: Date) {
    const oldTerminal = connection
      .select({ id: submission.id })
      .from(submission)
      .where(
        and(
          eq(submission.artifactId, artifact.id),
          inArray(submission.status, ["rejected", "withdrawn"]),
          lt(submission.updatedAt, new Date(now.getTime() - submissionRetention)),
        ),
      );
    const retry = connection
      .select({ id: operation.id })
      .from(operation)
      .where(
        and(
          eq(operation.kind, kind),
          eq(operation.artifactId, artifact.id),
          sql`${operation.result}->>'stage' = 'retry'`,
        ),
      );
    return or(
      and(
        inArray(artifact.status, ["uploading", "invalid"]),
        lte(artifact.expiresAt, now),
        lt(artifact.createdAt, new Date(now.getTime() - incompleteRetention)),
      ),
      and(eq(artifact.status, "ready"), exists(oldTerminal)),
      and(eq(artifact.status, "deleting"), or(lt(artifact.updatedAt, new Date(now.getTime() - lease)), exists(retry))),
    );
  }
  return {
    async candidates(now: Date, after?: string) {
      const rows = await db
        .select({ id: artifact.id })
        .from(artifact)
        .where(and(after ? gt(artifact.id, after) : undefined, candidatesWhere(db, now)))
        .orderBy(asc(artifact.id))
        .limit(8);
      return rows.map((r) => r.id);
    },
    async claim(ids: string[], now: Date): Promise<DeletionClaim[]> {
      return systemPublicationTransaction(db, async (tx) => {
        const rows = await tx
          .select({
            id: artifact.id,
            objectKey: artifact.objectKey,
            status: artifact.status,
            expiresAt: artifact.expiresAt,
            createdAt: artifact.createdAt,
            intentDigest: artifact.intentDigest,
          })
          .from(artifact)
          .where(and(inArray(artifact.id, ids), candidatesWhere(tx, now)))
          .orderBy(asc(artifact.id))
          .for("update", { skipLocked: true });
        if (!rows.length) return [];
        const retained = new Set((await storedDefinitions(tx)).map((d) => d.artifactId));
        const refs = await tx
          .select({ artifactId: submission.artifactId, status: submission.status, updatedAt: submission.updatedAt })
          .from(submission)
          .where(
            inArray(
              submission.artifactId,
              rows.map((r) => r.id),
            ),
          )
          .for("share");
        const claims: DeletionClaim[] = [];
        for (const row of rows) {
          if (
            retained.has(row.id) ||
            !canCollectArtifact(
              row,
              refs.filter((ref) => ref.artifactId === row.id),
              now,
            )
          )
            continue;
          const result = { stage: "deleting" },
            updatedAt = new Date();
          const [attempt] = await tx
            .insert(operation)
            .values({
              operationId: crypto.randomUUID(),
              kind,
              artifactId: row.id,
              actorId: "system",
              targetDigest: row.intentDigest,
              generation: 1,
              result,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [operation.kind, operation.artifactId],
              set: { generation: sql`${operation.generation} + 1`, updatedAt, result },
            })
            .returning({ operationId: operation.operationId, generation: operation.generation });
          await tx.update(artifact).set({ status: "deleting", updatedAt }).where(eq(artifact.id, row.id));
          claims.push({
            artifactId: row.id,
            objectKey: row.objectKey,
            operationId: attempt!.operationId,
            generation: attempt!.generation!,
          });
        }
        return claims;
      });
    },
    async finish(claim: DeletionClaim, errorCode?: ObjectStoreError["code"]) {
      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ status: artifact.status })
          .from(artifact)
          .where(eq(artifact.id, claim.artifactId))
          .for("update");
        if (locked?.status !== "deleting") return false;
        const updatedAt = new Date();
        const [recorded] = await tx
          .update(operation)
          .set({ updatedAt, result: errorCode ? { stage: "retry", errorCode } : { stage: "deleted" } })
          .where(and(eq(operation.operationId, claim.operationId), eq(operation.generation, claim.generation)))
          .returning({ id: operation.id });
        if (!recorded) return false;
        if (!errorCode)
          await tx.update(artifact).set({ status: "deleted", updatedAt }).where(eq(artifact.id, claim.artifactId));
        return true;
      });
    },
  };
}

/** Persistence contract used by the storage-side collector. */
export type ReconciliationRepository = ReturnType<typeof reconciliationRepository>;
