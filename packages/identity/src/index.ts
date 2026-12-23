import { Elysia } from "elysia";
import { createAuthFactory } from "./adapters/better-auth";
import {
  activePlatformPermission,
  createIdentityRepository,
  createIdentityTransaction,
  lockActiveWorkbenchMember,
  lockWorkbenchMemberSession,
} from "./repositories/identity";
import { createIdentityRoutes } from "./routes/identity";
import { createEnterpriseDirectoryRoutes } from "./routes/enterprise-directory";
import { createEnterpriseDirectory } from "./services/enterprise-directory";
import { createIdentityService } from "./services/identity";
import { createAccountSessionService } from "./services/account-sessions";
import { createOidcRepository } from "./repositories/oidc";
import { createOidcService } from "./services/oidc";
import { createSessionReader, createWorkbenchCookieReader } from "./adapters/session-reader";
import { createSessionCookieRoutes } from "./routes/session-cookies";
import type { IdentityDependencies } from "./types";

export { activePlatformPermission, assertGrantUsers, assertGrantOrganizations } from "./repositories/identity";
export { IdentityError } from "./types";
export { directoryMembersWithPermission } from "./services/enterprise-directory";
export type { Actor, Role, MemberLifecycle, OrganizationLifecycle, IdentityOidcConfig, WorkbenchLoginAnchor } from "./types";

/** Assembles account sessions and tenant administration. */
export function createIdentityModule({ db, memberLifecycle, organizationLifecycle, ...config }: IdentityDependencies) {
  const authFor = createAuthFactory(config);
  const auth = authFor(db);
  const sessions = createSessionReader(auth);
  const service = createIdentityService(authFor, createIdentityRepository(db), createIdentityTransaction(db), sessions, memberLifecycle, organizationLifecycle);
  const { bootstrapAdmin, actor, actorSession, membership, activeMember, requireOrg, workspaceMember, withActiveAssignee, directory } = service;
  const oidc = config.oidc ? createOidcService(config.oidc, auth, service, createOidcRepository(db)) : undefined;
  const routes = createIdentityRoutes(service, auth,
    createAccountSessionService(auth, createIdentityTransaction(db), authFor, sessions), oidc);
  const core = createSessionCookieRoutes(sessions).use(routes.core);
  const administration = routes.administration.use(createEnterpriseDirectoryRoutes(createEnterpriseDirectory(db), actor, config.baseURL));
  return {
    core, administration,
    // Preserve the combined factory entry for standalone consumers and integration fixtures.
    plugin: new Elysia().use(core).use(administration),
    bootstrapAdmin,
    actor,
    actorSession,
    workbenchCookie: createWorkbenchCookieReader(auth),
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
