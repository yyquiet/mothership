import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  requirePublicationPermission,
  PublicationError,
  systemPublicationTransaction,
  type SystemPublicationContext,
  type SystemPublicationDependencies,
} from "@mothership/publications";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type {
  PluginApprovalInput,
  PluginApprovalReply,
  PluginDefinition,
  PluginRejectionInput,
  PluginRejectionReply,
  PluginSubmission,
} from "../../contracts";
import { reviewRepository } from "../repositories/review";
import { submissionRepository } from "../repositories/submissions";
import { checkMaintainer } from "./maintainer";
import { publicationStore } from "./publication-store";
import { checkDependencies, type PluginDependencies } from "./dependencies";
import { SubmissionError, validText } from "./submission-types";

type Actor = SystemPublicationContext<PluginDefinition>["actor"];
type ReviewStore = ReturnType<typeof reviewRepository>;

/** Recheck the B2 snapshot under row locks before registering or updating its resource. */
async function assertReviewedSnapshot(
  connection: PostgresJsDatabase,
  repo: ReviewStore,
  submission: PluginSubmission,
  input: PluginApprovalInput,
  activeAdmin: import("./maintainer").ActivePluginAdmin,
) {
  const artifact = await repo.lockArtifact(submission.artifactId);
  const { artifactId, ...definition } = submission.definition;
  if (
    artifact?.status !== "ready" ||
    artifactId !== artifact.id ||
    input.artifactSha256 !== artifact.sha256 ||
    definition.sha256 !== artifact.sha256 ||
    definition.size !== artifact.size ||
    submission.packageName !== definition.packageName ||
    submission.packageVersion !== definition.packageVersion ||
    !isDeepStrictEqual(definition, artifact.inspection?.definition)
  )
    throw new SubmissionError(409, "artifact-changed");
  const owner = await submissionRepository(connection).maintainer(submission.resourceId, submission.packageName);
  await checkMaintainer(owner, submission.resourceId, submission.packageName, submission.authorId, () =>
    activeAdmin(connection, submission.authorId),
  );
}

/** Stages only the approved snapshot; first publication becomes disabled before the transaction commits. */
async function preparePublicationDraft(
  store: ReturnType<typeof publicationStore>,
  actor: Actor,
  submission: PluginSubmission,
  revision: number | null,
) {
  const { resourceId, name, definition } = submission;
  if (resourceId) {
    if (revision === null) throw new SubmissionError(409, "resource-revision-changed");
    return store.saveDraft(actor, resourceId, { name, definition, revision });
  }
  if (revision !== null) throw new SubmissionError(409, "resource-revision-changed");
  // Scoped npm names may exceed the system key length or contain '/' and '@'.
  return store.create(actor, { key: submission.id, name, definition });
}

/** Atomically commits a review decision and its replayable original result. */
export function reviewService({
  db,
  identity,
  sources,
}: SystemPublicationDependencies & {
  sources?: PluginDependencies;
}) {
  async function decide<Result extends PluginApprovalReply | PluginRejectionReply>(
    actor: Actor,
    kind: "plugin-approve" | "plugin-reject",
    submissionId: string,
    revision: number,
    operationId: string,
    fields: (string | number | null)[],
    apply: (connection: PostgresJsDatabase, repo: ReviewStore, submission: PluginSubmission) => Promise<Result>,
  ): Promise<Result> {
    requirePublicationPermission(actor, "plugin.review");
    if (kind === "plugin-approve") requirePublicationPermission(actor, "plugin.publish");
    const digest = createHash("sha256")
      .update(JSON.stringify([submissionId, revision, ...fields]))
      .digest("hex");
    return systemPublicationTransaction(db, async (connection) => {
      if (!await identity.activePlatformPermission(connection, actor.userId, "plugin.review") ||
          (kind === "plugin-approve" && !await identity.activePlatformPermission(connection, actor.userId, "plugin.publish")))
        throw new SubmissionError(403, "admin-required");
      const repo = reviewRepository(connection);
      const previous = await repo.operation(operationId);
      if (previous) {
        if (previous.kind !== kind || previous.actorId !== actor.userId || previous.targetDigest !== digest)
          throw new SubmissionError(409, "operation-conflict");
        const result = previous.result as Result;
        if (kind === "plugin-reject" && !("submittedAt" in result)) {
          // Older receipts predate the public timestamp. The frozen submission retains its original time.
          const { submittedAt } = await repo.lockSubmission(submissionId);
          return { ...result, submittedAt };
        }
        return result;
      }
      const submission = await repo.lockSubmission(submissionId);
      if (submission.status !== "pending" || submission.revision !== revision)
        throw new SubmissionError(409, "submission-changed");
      const result = await apply(connection, repo, submission);
      await repo.record({
        kind,
        operationId,
        actorId: actor.userId,
        targetDigest: digest,
        submissionId,
        resourceId: result.resourceId,
        versionId: kind === "plugin-approve" ? result.id : null,
        result,
      });
      return result;
    });
  }
  return {
    async preview(actor: Actor, submission: PluginSubmission) {
      if (submission.status !== "pending" || !submission.resourceId || !submission.definition.dependencies.length) return submission;
      const entry = await publicationStore(db, identity, sources).get(actor, submission.resourceId);
      if (!entry) return submission;
      try {
        const dependencyWarnings = await checkDependencies({ actor, connection: db,
          organizationIds: entry.organizationIds, userIds: entry.userIds }, submission.definition.dependencies, sources);
        return dependencyWarnings.length ? { ...submission, dependencyWarnings } : submission;
      } catch (error) {
        // An invalid dependency must not prevent inspection or rejection of a pending submission.
        if (error instanceof PublicationError) return { ...submission, dependencyWarnings: [error.message] };
        throw error;
      }
    },
    approve(actor: Actor, input: PluginApprovalInput) {
      return decide<PluginApprovalReply>(
        actor,
        "plugin-approve",
        input.submissionId,
        input.submissionRevision,
        input.operationId,
        [input.resourceRevision, input.artifactSha256],
        async (connection, repo, submission) => {
          await assertReviewedSnapshot(connection, repo, submission, input, (tx, id) => identity.activePlatformPermission(tx, id, "plugin.write"));
          const store = publicationStore(connection, identity, sources);
          const entry = await preparePublicationDraft(store, actor, submission, input.resourceRevision);
          if (!submission.resourceId) await repo.claimName(entry.id, submission.packageName, submission.authorId);
          const version = await store.publishDraft(actor, entry.id, entry.revision, submission.notes);
          await repo.markPublished(submission.id, entry.id, version.id, actor.userId);
          return { ...version, publishedAt: version.publishedAt.toISOString(), withdrawnAt: null };
        },
      );
    },
    reject(actor: Actor, submissionId: string, input: PluginRejectionInput) {
      const reason = input.reason.trim();
      if (!reason || !validText(reason, 2000)) throw new SubmissionError(422, "invalid-rejection-reason");
      return decide<PluginRejectionReply>(
        actor,
        "plugin-reject",
        submissionId,
        input.submissionRevision,
        input.operationId,
        [reason],
        (_connection, repo, submission) => repo.markRejected(submission.id, reason, actor.userId),
      );
    },
  };
}
