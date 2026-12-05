import { createAuthFactory } from "./adapters/better-auth";
import {
  activePlatformAdmin,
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
import type { IdentityDependencies } from "./types";

export { IdentityError } from "./types";
export type { Actor, Role, MemberLifecycle, IdentityOidcConfig, WorkbenchLoginAnchor } from "./types";

/** Assembles account sessions and tenant administration. */
export function createIdentityModule({ db, memberLifecycle, ...config }: IdentityDependencies) {
  const authFor = createAuthFactory(config);
  const auth = authFor(db);
  const service = createIdentityService(auth, authFor, createIdentityRepository(db), createIdentityTransaction(db), memberLifecycle);
  const { bootstrapAdmin, actor, actorSession, membership, activeMember, requireOrg, workspaceMember, withActiveAssignee, directory } = service;
  const oidc = config.oidc ? createOidcService(config.oidc, auth, service, createOidcRepository(db)) : undefined;
  return {
    plugin: createIdentityRoutes(
      service,
      auth,
      createAccountSessionService(auth, createIdentityTransaction(db), authFor),
      oidc,
    ),
    bootstrapAdmin,
    actor,
    actorSession,
    activePlatformAdmin,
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
