import { createAuthFactory } from "./adapters/better-auth";
import {
  activePlatformPermission,
  createIdentityRepository,
  createIdentityTransaction,
  lockActiveWorkbenchMember,
  lockWorkbenchMemberSession,
} from "./repositories/identity";
import { createIdentityRoutes } from "./routes/identity";
import { createIdentityService } from "./services/identity";
import { createAccountSessionService } from "./services/account-sessions";
import { createOidcRepository } from "./repositories/oidc";
import { createOidcService } from "./services/oidc";
import { createSessionReader } from "./adapters/session-reader";
import { createSessionCookieRoutes } from "./routes/session-cookies";
import type { IdentityDependencies } from "./types";

export { activePlatformPermission, assertGrantUsers, assertGrantOrganizations } from "./repositories/identity";
export { IdentityError } from "./types";
export type { Actor, Role, MemberLifecycle, OrganizationLifecycle, IdentityOidcConfig, WorkbenchLoginAnchor } from "./types";

/** Assembles account sessions and tenant administration. */
export function createIdentityModule({ db, memberLifecycle, organizationLifecycle, ...config }: IdentityDependencies) {
  const authFor = createAuthFactory(config);
  const auth = authFor(db);
  const sessions = createSessionReader(auth);
  const service = createIdentityService(authFor, createIdentityRepository(db), createIdentityTransaction(db), sessions, memberLifecycle, organizationLifecycle);
  const { bootstrapAdmin, actor, actorSession, membership, activeMember, requireOrg, workspaceMember, withActiveAssignee, directory } = service;
  const oidc = config.oidc ? createOidcService(config.oidc, auth, service, createOidcRepository(db)) : undefined;
  return {
    plugin: createSessionCookieRoutes(sessions).use(createIdentityRoutes(
      service,
      auth,
      createAccountSessionService(auth, createIdentityTransaction(db), authFor, sessions),
      oidc,
    )),
    bootstrapAdmin,
    actor,
    actorSession,
    activePlatformPermission,
    lockActiveWorkbenchMember,
    lockWorkbenchMemberSession,
    membership,
    activeMember,
    requireOrg,
    workspaceMember,
    withActiveAssignee,
    directory,
  };
}

export { identityErrorCodes } from "./types";
