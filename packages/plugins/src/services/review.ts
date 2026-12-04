import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  createSystemPublications,
  requireSystemPublicationAdmin,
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
import { comparePluginVersions } from "./version";
import { SubmissionError, validText } from "./submission-types";

type Actor = SystemPublicationContext<PluginDefinition>["actor"];
type ReviewStore = ReturnType<typeof reviewRepository>;

/** Withdrawn versions retain both their SemVer precedence and immutable byte identity. */
function publicationStore(connection: PostgresJsDatabase, identity: SystemPublicationDependencies["identity"]) {
  return createSystemPublications<PluginDefinition>({
    db: connection,
    identity,
    kind: "plugin",
    preparePublish(definition, context) {
      if (
        context.entry?.versions.some(
          (v) =>
            comparePluginVersions(definition.packageVersion, v.definition.packageVersion) <= 0 ||
            definition.sha256 === v.definition.sha256,
        )
      )
        throw new SubmissionError(409, "version-not-new");
      return definition;
    },
  });
}

/** Recheck the B2 snapshot under row locks before registering or updating its resource. */
async function assertReviewedSnapshot(
  connection: PostgresJsDatabase,
  repo: ReviewStore,
  submission: PluginSubmission,
  input: PluginApprovalInput,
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
  checkMaintainer(owner, submission.resourceId, submission.packageName, submission.authorId);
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
  const created = await store.create(actor, { key: submission.id, name, definition });
  return store.setEnabled(actor, created.id, false, created.revision);
}

/** Atomically commits a review decision and its replayable original result. */
export function reviewService({ db, identity }: SystemPublicationDependencies) {
  async function decide<Result extends PluginApprovalReply | PluginRejectionReply>(
    actor: Actor,
    kind: "plugin-approve" | "plugin-reject",
    submissionId: string,
    revision: number,
    operationId: string,
    fields: (string | number | null)[],
    apply: (connection: PostgresJsDatabase, repo: ReviewStore, submission: PluginSubmission) => Promise<Result>,
  ): Promise<Result> {
    requireSystemPublicationAdmin(actor);
    const digest = createHash("sha256")
      .update(JSON.stringify([submissionId, revision, ...fields]))
      .digest("hex");
    return systemPublicationTransaction(db, async (connection) => {
      const repo = reviewRepository(connection);
      const previous = await repo.operation(operationId);
      if (previous) {
        if (previous.kind !== kind || previous.actorId !== actor.userId || previous.targetDigest !== digest)
          throw new SubmissionError(409, "operation-conflict");
        return previous.result as Result;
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
    approve(actor: Actor, input: PluginApprovalInput) {
      return decide<PluginApprovalReply>(
        actor,
        "plugin-approve",
        input.submissionId,
        input.submissionRevision,
        input.operationId,
        [input.resourceRevision, input.artifactSha256],
        async (connection, repo, submission) => {
          await assertReviewedSnapshot(connection, repo, submission, input);
          const store = publicationStore(connection, identity);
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
