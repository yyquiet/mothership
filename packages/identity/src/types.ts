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
export interface IdentityOidcConfig {
  clientId: string;
  clientSecret: string;
  redirectURI: string;
  /** Single deployment-approved HTTP origin, including local development. Never a wildcard. */
  trustedHttpOrigin?: string;
}
export interface IdentityDependencies { db: PostgresJsDatabase; baseURL: string; secret: string; memberLifecycle?: MemberLifecycle; organizationLifecycle?: OrganizationLifecycle; oidc?: IdentityOidcConfig }
/** Server-only anchor for the exact signed-in login used by a workbench handoff. */
export interface WorkbenchLoginAnchor { id: string; tokenDigest: string }
/** Domain-owned reasons, normalized to upper snake case at the HTTP boundary. */
export const identityErrorCodes = [
  "ACCOUNT_BUSY", "ACCOUNT_CHANGED", "ACCOUNT_EMAIL_INVALID",
  "ACCOUNT_SESSION_EXPIRED", "ACCOUNT_SESSION_FAILED", "ACCOUNT_SESSION_LIMIT", "ACCOUNT_LOGIN_JSON_REQUIRED",
  "ACCOUNT_NAME_REQUIRED", "ACCOUNT_NOT_FOUND", "ACCOUNT_SELF_SUSPENSION", "ACCOUNT_LAST_PLATFORM_ADMIN",
  "ORGANIZATION_NAME_REQUIRED", "ORGANIZATION_NOT_FOUND", "MEMBER_OR_ORGANIZATION_INACTIVE",
  "MEMBER_NOT_FOUND", "MEMBER_GENERATION_CHANGED", "ORGANIZATION_LAST_ADMIN", "ROLE_NOT_ASSIGNABLE",
  "GRANT_USER_UNKNOWN", "GRANT_ORGANIZATION_UNKNOWN", "INVITATION_ALREADY_ACCEPTED", "INVITATION_REVOKED",
  "INVITATION_EXPIRED", "INVITATION_ORGANIZATION_INACTIVE", "INVITATION_ORGANIZATION_DISABLED",
  "INVITATION_ROLE_INVALID", "INVITATION_ACCOUNT_DISABLED", "INVITATION_EMAIL_REGISTERED",
  "INVITATION_MEMBER_EXISTS", "INVITATION_MEMBER_DISABLED", "INVITATION_PENDING", "INVITATION_NOT_FOUND",
  "INVITATION_ORGANIZATION_REQUIRED", "INVITATION_LINK_INVALID", "INVITATION_ROLE_UNAVAILABLE",
  "INVITATION_SIGN_IN_REQUIRED", "INVITATION_SIGN_OUT_REQUIRED", "INVITATION_PROFILE_REQUIRED",
  "INVITATION_ALREADY_MEMBER", "DIRECTORY_JSON_REQUIRED", "DIRECTORY_SNAPSHOT_REQUIRED",
  "DIRECTORY_SNAPSHOT_SIZE_LIMIT", "DIRECTORY_REQUEST_INVALID", "DIRECTORY_ORIGIN_INVALID",
  "DIRECTORY_SOURCE_UNAVAILABLE", "DIRECTORY_GENERATION_CHANGED", "DIRECTORY_REVISION_CONFLICT",
  "DIRECTORY_SNAPSHOT_INVALID", "DIRECTORY_SNAPSHOT_EXPIRED", "DIRECTORY_DUPLICATE_MAPPING",
  "DIRECTORY_USER_UNMAPPED", "DIRECTORY_RELATION_LIMIT", "DIRECTORY_SYNC_FAILED", "DIRECTORY_USER_UNKNOWN",
  "DIRECTORY_ORGANIZATION_UNKNOWN", "ACCOUNT_BOOTSTRAP_CONFLICT",
] as const;

/** Platform principal. Role labels are display metadata and grant no authority by themselves. */
export interface Actor {
  userId: string;
  email: string;
  platformAdmin: boolean;
  role?: string | null;
  roleName?: string | null;
  permissions?: Permissions;
}
type IdentityCode = typeof identityErrorCodes[number] | "PERMISSION_DENIED" | "UNAUTHENTICATED" | "RATE_LIMITED";
type LimitCode = "ACCOUNT_SESSION_LIMIT" | "DIRECTORY_RELATION_LIMIT";
type ErrorDetails = [code?: Exclude<IdentityCode, LimitCode | "DIRECTORY_SNAPSHOT_SIZE_LIMIT">]
  | [code: LimitCode, params: { limit: number }]
  | [code: "DIRECTORY_SNAPSHOT_SIZE_LIMIT", params: { maxBytes: number }];

export class IdentityError extends Error {
  readonly code?: IdentityCode;
  readonly params?: { limit: number } | { maxBytes: number };

  constructor(readonly status: number, message: string, ...details: ErrorDetails) {
    super(message);
    [this.code, this.params] = details;
  }

  /** Native login prechecks and ordinary API routes share the same public fields. */
  publicBody() {
    return { error: this.message, code: this.code, params: this.params };
  }
}
