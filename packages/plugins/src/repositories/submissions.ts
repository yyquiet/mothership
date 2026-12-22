import { and, desc, eq, gt, sql } from "drizzle-orm";
import { SubmissionError } from "../services/submission-types";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pluginArtifact, pluginMaintainer, pluginOperation, pluginSubmission } from "../../db/schema";
import type { PluginArchiveInspection, PluginSubmission } from "../../contracts";

export type Artifact = typeof pluginArtifact.$inferSelect;
type VerifyCommit = (connection: PostgresJsDatabase) => Promise<void>;
type Candidate = typeof pluginSubmission.$inferSelect;

/** Maps private database fields to the public frozen submission contract. */
export function presentSubmission(row: Candidate): PluginSubmission {
  const {
    id,
    resourceId,
    artifactId,
    name,
    packageName,
    packageVersion,
    notes,
    definition,
    sourceCode,
    authorId,
    organizationId,
    workspaceId,
    createdAt,
    revision,
    status,
    reason,
    publishedVersionId,
  } = row;
  return {
    id,
    resourceId,
    artifactId,
    name,
    packageName,
    packageVersion,
    notes,
    definition,
    sourceCode: sourceCode ?? [],
    authorId,
    source: { kind: "managed-dsh", organizationId, workspaceId },
    submittedAt: createdAt.toISOString(),
    revision,
    status,
    reason,
    publishedVersionId,
  };
}

/** Serialize first-time submissions with console releases, even before there is a maintainer row to lock. */
export async function lockPackageName(tx: PostgresJsDatabase, packageName: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(161606, hashtext(${packageName}))`);
}

/** Owns all plugin submission persistence; storage calls occur outside DB transactions. */
export function submissionRepository(db: PostgresJsDatabase) {
  async function maintainer(resourceId: string | null, name: string, connection = db) {
    const [row] = await connection
      .select()
      .from(pluginMaintainer)
      .where(resourceId ? eq(pluginMaintainer.resourceId, resourceId) : eq(pluginMaintainer.packageName, name));
    return row;
  }
  async function forArtifact(id: string, connection = db) {
    const [row] = await connection.select().from(pluginSubmission).where(eq(pluginSubmission.artifactId, id));
    return row && presentSubmission(row);
  }
  async function existing(workspace: string, user: string, key: string) {
    const [row] = await db
      .select()
      .from(pluginArtifact)
      .where(
        and(
          eq(pluginArtifact.workspaceId, workspace),
          eq(pluginArtifact.uploaderId, user),
          eq(pluginArtifact.idempotencyKey, key),
        ),
      );
    return row;
  }
  async function claimed(id: string, connection = db) {
    const [row] = await connection
      .select({ id: pluginOperation.id })
      .from(pluginOperation)
      .where(and(eq(pluginOperation.operationId, id), eq(pluginOperation.kind, "plugin-upload")));
    return !!row;
  }
  return {
    connection: db,
    claimed,
    maintainer,
    forArtifact,
    existing,
    async sourceCode(resourceId: string, versionId: string) {
      const [row] = await db.select({ sourceCode: pluginSubmission.sourceCode }).from(pluginSubmission)
        .where(and(eq(pluginSubmission.resourceId, resourceId), eq(pluginSubmission.publishedVersionId, versionId), eq(pluginSubmission.status, "published")));
      return row?.sourceCode ?? [];
    },
    async insertIntent(
      row: typeof pluginArtifact.$inferInsert,
      verify: VerifyCommit,
      issue: () => string,
      release: (proof: string) => void,
    ) {
      return db.transaction(async (tx) => {
        // Issue after BEGIN. A failed or skipped write releases its slot; an uncertain COMMIT keeps it for reconciliation.
        const proof = issue();
        try {
          const [created] = await tx
            .insert(pluginArtifact)
            .values({ ...row, sourceProofId: proof })
            .onConflictDoNothing({
              target: [pluginArtifact.workspaceId, pluginArtifact.uploaderId, pluginArtifact.idempotencyKey],
            })
            .returning();
          if (created) await verify(tx);
          else release(proof);
          return created;
        } catch (error) {
          release(proof);
          throw error;
        }
      });
    },
    async artifact(id: string) {
      const [row] = await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id));
      return row;
    },
    /** Durable first-writer claim survives process death before the S3 acknowledgement. */
    async claim(row: Artifact) {
      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ status: pluginArtifact.status, expiresAt: pluginArtifact.expiresAt })
          .from(pluginArtifact)
          .where(eq(pluginArtifact.id, row.id))
          .for("update");
        if (locked?.status === "ready") return "existing";
        if (locked?.status !== "uploading" || locked.expiresAt <= new Date()) return "closed";
        const inserted = await tx
          .insert(pluginOperation)
          .values({
            kind: "plugin-upload",
            actorId: row.uploaderId,
            workspaceId: row.workspaceId,
            operationId: row.id,
            targetDigest: row.intentDigest,
          })
          .onConflictDoNothing({ target: pluginOperation.operationId })
          .returning({ id: pluginOperation.id });
        return inserted.length ? "acquired" : "existing";
      });
    },
    /** Serializes replacement of an unclaimed intent with the late arrival of the original Host. */
    async abandon(id: string, verify: VerifyCommit) {
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(pluginArtifact).where(eq(pluginArtifact.id, id)).for("update");
        if (!row || (await claimed(id, tx))) return;
        if (row.status === "invalid") return row;
        if (row.status !== "uploading") return;
        const [closed] = await tx
          .update(pluginArtifact)
          .set({ status: "invalid", updatedAt: new Date() })
          .where(eq(pluginArtifact.id, id))
          .returning();
        await verify(tx);
        return closed;
      });
    },
    async invalidate(id: string) {
      await db
        .update(pluginArtifact)
        .set({ status: "invalid", updatedAt: new Date() })
        .where(and(eq(pluginArtifact.id, id), eq(pluginArtifact.status, "uploading")));
    },
    async freeze(
      row: Artifact,
      inspected: PluginArchiveInspection,
      validate: (
        owner: Awaited<ReturnType<typeof maintainer>>,
        definition: PluginSubmission["definition"],
        tx: PostgresJsDatabase,
      ) => Promise<void>,
      verify: VerifyCommit,
    ) {
      return db.transaction(async (tx) => {
        const [locked] = await tx.select().from(pluginArtifact).where(eq(pluginArtifact.id, row.id)).for("update");
        if (locked?.status === "ready") {
          await verify(tx);
          return forArtifact(row.id, tx);
        }
        if (locked?.status !== "uploading" || locked.expiresAt <= new Date()) return;
        if (locked.sourceKind !== "managed-dsh" || !locked.organizationId || !locked.workspaceId)
          throw new SubmissionError(403, "upload-proof-invalid");
        await lockPackageName(tx, row.expectedPackageName);
        const definition = { ...inspected.definition, artifactId: row.id };
        const [created] = await tx
          .insert(pluginSubmission)
          .values({
            artifactId: row.id,
            resourceId: row.targetResourceId,
            name: row.submissionName,
            notes: row.submissionNotes,
            packageName: definition.packageName,
            packageVersion: definition.packageVersion,
            definition,
            sourceCode: row.sourceCode,
            authorId: row.uploaderId,
            organizationId: locked.organizationId,
            workspaceId: locked.workspaceId,
          })
          .onConflictDoNothing()
          .returning();
        if (!created) return;
        // The pending-name index serializes this insert with an earlier review of the same package.
        await validate(await maintainer(row.targetResourceId, row.expectedPackageName, tx), definition, tx);
        const [ready] = await tx
          .update(pluginArtifact)
          .set({
            status: "ready",
            sha256: definition.sha256,
            size: definition.size,
            inspection: inspected,
            updatedAt: new Date(),
          })
          .where(and(eq(pluginArtifact.id, row.id), gt(pluginArtifact.expiresAt, sql`clock_timestamp()`)))
          .returning({ id: pluginArtifact.id });
        if (!ready) throw new SubmissionError(410, "upload-expired");
        // Every potentially blocking insert/update is complete. A failed proof rolls both writes back.
        await verify(tx);
        return presentSubmission(created);
      });
    },
    async list(authorId?: string) {
      const rows = await db
        .select()
        .from(pluginSubmission)
        .where(authorId === undefined ? undefined : eq(pluginSubmission.authorId, authorId))
        .orderBy(desc(pluginSubmission.createdAt), desc(pluginSubmission.id));
      return rows.map(presentSubmission);
    },
    async byId(id: string, authorId?: string) {
      const [row] = await db
        .select()
        .from(pluginSubmission)
        .where(
          and(
            eq(pluginSubmission.id, id),
            authorId === undefined ? undefined : eq(pluginSubmission.authorId, authorId),
          ),
        );
      return row && presentSubmission(row);
    },
    async withdraw(id: string, authorId: string, revision: number, verify: VerifyCommit) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(pluginSubmission)
          .set({ status: "withdrawn", revision: sql`${pluginSubmission.revision} + 1`, updatedAt: new Date() })
          .where(
            and(
              eq(pluginSubmission.id, id),
              eq(pluginSubmission.authorId, authorId),
              eq(pluginSubmission.status, "pending"),
              eq(pluginSubmission.revision, revision),
            ),
          )
          .returning();
        if (row) await verify(tx);
        return row && presentSubmission(row);
      });
    },
  };
}

export type SubmissionRepository = ReturnType<typeof submissionRepository>;
