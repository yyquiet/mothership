import type { Permissions } from "@mothership/authorization";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

/** A stable key from the deployment role catalog. */
export type Role = string;
/** Records workspace intent on the identity transaction, after authorization and the organization lock. */
export type MemberLifecycle = (connection: PostgresJsDatabase, orgId: string, memberId: string,
  action: "stop" | "retain" | "delete") => Promise<void | (() => void)>;
/** Records organization suspension in the identity transaction and can notify after commit. */
export type OrganizationLifecycle = (connection: PostgresJsDatabase, orgId: string) => Promise<void | (() => void)>;
/** Registers the single server-side WeKnora OIDC client; omit to disable the provider. */
export interface IdentityOidcConfig { clientId: string; clientSecret: string; redirectURI: string }
export interface IdentityDependencies { db: PostgresJsDatabase; baseURL: string; secret: string; memberLifecycle?: MemberLifecycle; organizationLifecycle?: OrganizationLifecycle; oidc?: IdentityOidcConfig }
/** Server-only anchor for the exact signed-in login used by a workbench handoff. */
export interface WorkbenchLoginAnchor { id: string; tokenDigest: string }
/** Platform principal. Role labels are display metadata and grant no authority by themselves. */
export interface Actor {
  userId: string;
  email: string;
  platformAdmin: boolean;
  role?: string | null;
  roleName?: string | null;
  permissions?: Permissions;
}
export class IdentityError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}
