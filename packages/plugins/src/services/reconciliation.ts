import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import type { PluginSubmission } from "../../contracts";
import type { Artifact } from "../repositories/submissions";
import type { DeletionClaim, ReconciliationRepository } from "../repositories/reconciliation";

const day = 24 * 60 * 60 * 1000;
export const incompleteRetention = day;
export const submissionRetention = 30 * day;
type Reference = { status: PluginSubmission["status"]; updatedAt: Date };

/** Evaluates locked rows. A ready object without its expected frozen submission needs investigation. */
export function canCollectArtifact(
  artifact: Pick<Artifact, "status" | "createdAt" | "expiresAt">,
  references: Reference[],
  now: Date,
) {
  const terminal = references.every(
    (r) =>
      (r.status === "withdrawn" || r.status === "rejected") &&
      r.updatedAt.getTime() < now.getTime() - submissionRetention,
  );
  if (!terminal) return false;
  if (artifact.status === "deleting") return true;
  if (artifact.status === "ready") return references.length > 0;
  return (
    (artifact.status === "uploading" || artifact.status === "invalid") &&
    !references.length &&
    artifact.expiresAt <= now &&
    artifact.createdAt.getTime() < now.getTime() - incompleteRetention
  );
}

/** Claims one bounded page at a time, releasing all DB locks before deleting immutable keys. */
export function artifactReconciliation(repo: ReconciliationRepository, store: ObjectStore | null) {
  async function remove(claim: DeletionClaim) {
    let errorCode: ObjectStoreError["code"] | undefined;
    try {
      await store!.delete(claim.objectKey, AbortSignal.timeout(30_000));
    } catch (error) {
      if (!(error instanceof ObjectStoreError && error.code === "missing"))
        errorCode = error instanceof ObjectStoreError ? error.code : "unavailable";
    }
    const recorded = await repo.finish(claim, errorCode);
    if (recorded && errorCode)
      console.warn({ operationId: claim.operationId, artifactId: claim.artifactId, stage: "retry", errorCode });
  }
  return async () => {
    if (!store) return;
    const now = new Date();
    let after: string | undefined;
    for (;;) {
      const ids = await repo.candidates(now, after);
      if (!ids.length) return;
      const claims = await repo.claim(ids, now);
      // All attempts must settle before shutdown may close either client, including after a DB failure.
      const results = await Promise.allSettled(claims.map(remove));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      after = ids.at(-1);
    }
  };
}
