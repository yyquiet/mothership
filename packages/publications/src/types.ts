import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { createIdentityModule } from "@mothership/identity";

export type ResourceScope = { organizationId: string; memberId: string };
export type ResourceAccess = (request: Request) => Promise<ResourceScope | null>;
export type PublicationDependencies = {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "actor" | "activeMember" | "requireOrg">;
};

export class PublicationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
