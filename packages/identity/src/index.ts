import { createAuthFactory } from "./adapters/better-auth";
import { createIdentityRepository, createIdentityTransaction } from "./repositories/identity";
import { createIdentityRoutes } from "./routes/identity";
import { createIdentityService } from "./services/identity";
import { createAccountSessionService } from "./services/account-sessions";
import type { IdentityDependencies } from "./types";

export { IdentityError } from "./types";
export type { Actor, Role, MemberLifecycle } from "./types";

/** Assembles account sessions and tenant administration. */
export function createIdentityModule({ db, memberLifecycle, ...config }: IdentityDependencies) {
  const authFor = createAuthFactory(config);
  const auth = authFor(db);
  const service = createIdentityService(auth, authFor, createIdentityRepository(db), createIdentityTransaction(db), memberLifecycle);
  const { bootstrapAdmin, actor, membership, activeMember, requireOrg, workspaceMember, withActiveAssignee, directory } = service;
  return { plugin: createIdentityRoutes(service, auth, createAccountSessionService(auth, createIdentityTransaction(db), authFor)), bootstrapAdmin, actor, membership, activeMember, requireOrg, workspaceMember, withActiveAssignee, directory };
}
