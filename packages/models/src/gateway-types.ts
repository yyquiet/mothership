import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { Actor } from "@mothership/identity";
import type { ResourceScope } from "@mothership/publications";
import type { OrganizationOption } from "../contracts";

/** Minimal identity directory; all account and membership reads stay inside identity. */
export interface GatewayDirectory {
  accounts(actor: Actor): Promise<{ id: string; name: string; email: string; organizations: OrganizationOption[] }[]>;
  account(id: string): Promise<{ id: string; name: string; email: string; organizations: OrganizationOption[] } | null>;
  organizations(actor: Actor): Promise<OrganizationOption[]>;
  member(scope: ResourceScope, tx?: PostgresJsDatabase): Promise<{ userId: string; generation: string; permissions?: Actor["permissions"] } | null>;
}

/** Runtime lookups preserve sandbox ownership and lease checks outside the models package. */
export interface GatewayManagement {
  secret: string;
  directory: GatewayDirectory;
  runtimeReference(request: Request): string | null;
  runtimeScope(reference: string): Promise<ResourceScope | null>;
}

/** Safe HTTP failure owned by the model control plane. */
export class GatewayError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** OpenAI-compatible inference failures remain separate from management API errors. */
export class GatewayInferenceError extends GatewayError {
  constructor(status: number, message: string, readonly code: string, readonly type = "access_denied") { super(status, message); }
}
