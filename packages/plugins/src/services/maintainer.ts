import type { SubmissionRepository } from "../repositories/submissions";
import { SubmissionError } from "./submission-types";

/** Enforces the permanent native name and author claim for uploads and reviews. */
export function checkMaintainer(
  owner: Awaited<ReturnType<SubmissionRepository["maintainer"]>>,
  resourceId: string | null,
  packageName: string,
  userId: string,
) {
  if (!resourceId && owner) throw new SubmissionError(409, "package-already-registered");
  if (resourceId && (!owner || owner.userId !== userId)) throw new SubmissionError(403, "maintainer-required");
  if (owner && owner.packageName !== packageName) throw new SubmissionError(409, "package-name-changed");
}
