import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  pluginArtifact as artifact,
  pluginSubmission as submission,
  pluginMaintainer as maintainer,
  pluginInstallation as installation,
  pluginOperation as operation,
} from "../../db/schema";
import type { PluginDefinition } from "../../contracts";

/** Plugin-owned persistence probes and targeted fault injection for disposable integration databases. */
export function pluginTestState(db: PostgresJsDatabase) {
  return {
    ageReceipt: (id: string, observedAt: Date) =>
      db.update(installation).set({ observedAt }).where(eq(installation.id, id)),
    artifacts: (id: string) => db.select().from(artifact).where(eq(artifact.id, id)),
    submissions: () => db.select().from(submission),
    submissionById: (id: string) => db.select().from(submission).where(eq(submission.id, id)),
    forArtifact: (id: string) => db.select().from(submission).where(eq(submission.artifactId, id)),
    operations: (id: string) => db.select().from(operation).where(eq(operation.artifactId, id)),
    reviewOperations: (id: string) => db.select().from(operation).where(eq(operation.operationId, id)),
    ownersByResource: (id: string) => db.select().from(maintainer).where(eq(maintainer.resourceId, id)),
    ownersByName: (name: string) => db.select().from(maintainer).where(eq(maintainer.packageName, name)),
    setArtifact: (
      id: string,
      patch: Partial<Pick<typeof artifact.$inferSelect, "expiresAt" | "createdAt" | "updatedAt" | "status">>,
    ) => db.update(artifact).set(patch).where(eq(artifact.id, id)),
    setSubmission: (id: string, status: "rejected" | "withdrawn" | "pending", updatedAt?: Date) =>
      db.update(submission).set({ status, updatedAt }).where(eq(submission.id, id)).returning(),
    lockArtifact: (id: string, noWait = false) =>
      db
        .select({ id: artifact.id, status: artifact.status })
        .from(artifact)
        .where(eq(artifact.id, id))
        .for("update", noWait ? { noWait: true } : {}),
    async addHistoricalRejection(id: string, definition: PluginDefinition, updatedAt: Date) {
      const [original] = await db.select().from(submission).where(eq(submission.id, id));
      await db
        .insert(submission)
        .values({
          ...original!,
          id: crypto.randomUUID(),
          artifactId: definition.artifactId,
          definition,
          status: "rejected",
          updatedAt,
        });
    },
    recordUploadClaim: (id: string, digest: string, actorId: string) =>
      db.insert(operation).values({ kind: "plugin-upload", operationId: id, targetDigest: digest, actorId }),
    replaceReviewReceipt: (id: string, result: unknown) =>
      db.update(operation).set({ result }).where(eq(operation.operationId, id)),
    claimName: (resourceId: string, packageName: string, userId: string) =>
      db.insert(maintainer).values({ resourceId, packageName, userId }),
    async failApproval(failure: "submission" | "receipt") {
      if (failure === "submission") {
        await db.execute(
          sql`alter table plugin_submissions add constraint fail_review_commit check (status <> 'published') not valid`,
        );
        return () => db.execute(sql`alter table plugin_submissions drop constraint fail_review_commit`);
      }
      await db.execute(
        sql`alter table plugin_operations add constraint fail_new_receipt check (kind <> 'plugin-approve') not valid`,
      );
      return () => db.execute(sql`alter table plugin_operations drop constraint fail_new_receipt`);
    },
    async failArtifactReady() {
      await db.execute(sql`create function fail_ready() returns trigger language plpgsql as $function$
        begin if new.status='ready' then raise exception 'fixture fault'; end if; return new; end $function$`);
      await db.execute(
        sql`create trigger fail_ready before update on plugin_artifacts for each row execute function fail_ready()`,
      );
      return async () => {
        await db.execute(sql`drop trigger fail_ready on plugin_artifacts`);
        await db.execute(sql`drop function fail_ready()`);
      };
    },
  };
}
