import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { createIdentityModule } from "@mothership/identity";

export type ResourceScope = { organizationId: string; memberId: string };
export type ResourceAccess = (request: Request) => Promise<ResourceScope | null>;
export type PublicationDependencies = {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "actor" | "activeMember" | "requireOrg">;
};

export class PublicationError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

/** Stable reasons emitted by this module, including failures in successful responses. */
export const publicationErrorCodes = [
  "PUBLICATION_UNAVAILABLE",
  "PUBLICATION_NAME_INVALID",
  "PUBLICATION_RESOURCE_MISSING",
  "PUBLICATION_STALE_REVISION",
  "PUBLICATION_CLEANUP_FAILED",
  "PUBLICATION_VERSION_MISSING",
  "PUBLICATION_KEY_INVALID",
  "PUBLICATION_KEY_TAKEN",
  "PUBLICATION_NOTES_LIMIT",
  "PUBLICATION_DRAFT_REQUIRED",
  "PUBLICATION_WITHDRAWN_COPY",
  "PUBLICATION_COPY_UNSUPPORTED",
  "PUBLICATION_NOTHING_TO_DISCARD",
] as const;
