import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { SubmissionRepository } from "../repositories/submissions";
import { SubmissionError } from "./submission-types";

/** Verifies the submitting account's current platform role on the supplied connection. */
export type ActivePluginAdmin = (db: PostgresJsDatabase, userId: string) => Promise<boolean>;

/** Enforces the permanent native name and author claim for uploads and reviews. */
export async function checkMaintainer(
  owner: Awaited<ReturnType<SubmissionRepository["maintainer"]>>,
  resourceId: string | null,
  packageName: string,
  userId: string,
  isAdmin: () => Promise<boolean>,
) {
  if (!resourceId && owner) throw new SubmissionError(409, "package-already-registered");
  if (resourceId && (!owner || (owner.userId !== userId && !(await isAdmin()))))
    throw new SubmissionError(403, "maintainer-required");
  if (owner && owner.packageName !== packageName) throw new SubmissionError(409, "package-name-changed");
}
