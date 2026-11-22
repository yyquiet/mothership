import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { createIdentityModule } from "@mothership/identity";
import type { resource, version } from "../db/schema";

export type Audience = string[] | null;
export type ResourceScope = { organizationId: string; memberId: string };
export type ResourceAccess = (request: Request) => Promise<ResourceScope | null>;
export type PublicationDependencies = {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "actor" | "activeMember" | "requireOrg">;
};
export type Resource = typeof resource.$inferSelect;
export type Version<T> = Omit<typeof version.$inferSelect, "definition"> & { definition: T };
export type Published<T> = { resource: Resource; version: Version<T> };

export class PublicationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type DefinitionContext = { actor: import("@mothership/identity").Actor; organizationId: string; key?: string };
