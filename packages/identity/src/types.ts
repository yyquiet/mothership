import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type Role = "member" | "admin";
/** Records workspace intent on the identity transaction, after authorization and the organization lock. */
export type MemberLifecycle = (connection: PostgresJsDatabase, orgId: string, memberId: string,
  action: "stop" | "retain" | "delete") => Promise<void>;
export interface IdentityDependencies { db: PostgresJsDatabase; baseURL: string; secret: string; memberLifecycle?: MemberLifecycle }
export interface Actor { userId: string; email: string; platformAdmin: boolean }
export class IdentityError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}
