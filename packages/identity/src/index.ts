import { createAuthFactory } from "./adapters/better-auth";
import { createIdentityRepository, createIdentityTransaction } from "./repositories/identity";
import { createIdentityRoutes } from "./routes/identity";
import { createIdentityService } from "./services/identity";
import type { IdentityDependencies } from "./types";

export { IdentityError } from "./types";
export type { Actor, Role } from "./types";

/** Assembles account sessions and tenant administration. */
export function createIdentityModule({ db, ...config }: IdentityDependencies) {
  const authFor = createAuthFactory(config);
  const auth = authFor(db);
  const service = createIdentityService(auth, authFor, createIdentityRepository(db), createIdentityTransaction(db));
  const { bootstrapAdmin, actor, membership, activeMember, requireOrg } = service;
  return { plugin: createIdentityRoutes(service, auth), bootstrapAdmin, actor, membership, activeMember, requireOrg };
}
