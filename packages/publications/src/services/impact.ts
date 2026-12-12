import type { OrganizationIds } from "../../contracts";

/** Administrative snapshots retain both independent ways of granting access. */
export type PublicationScope = { organizationIds: OrganizationIds; userIds?: string[] };

/** Direct users can enter future organizations, so a finite organization list cannot cover them. */
export function hasGrantGap(target: PublicationScope, dependency: PublicationScope) {
  const allowed = dependency.organizationIds;
  if (allowed === null) return false;
  const organizations = new Set(allowed), users = new Set(dependency.userIds);
  return target.organizationIds === null || target.organizationIds.some(id => !organizations.has(id)) ||
    !!target.userIds?.some(id => !users.has(id));
}

/** Intersects proposed losses with each pin's previous grants, including future universal recipients. */
export async function organizationImpact<Ref extends PublicationScope & { dependencyVersionIds: string[] }>(
  refs: Ref[], allowed: string[], previous: Map<string, PublicationScope>, activeOrganizationIds: () => Promise<string[]>,
  proposedUsers?: string[],
) {
  const wasUniversal = (ref: Ref) => ref.dependencyVersionIds.some(id => previous.get(id)?.organizationIds === null);
  const currentOrganizations = refs.some(ref => ref.organizationIds === null && wasUniversal(ref)) ? await activeOrganizationIds() : [];
  const retained = new Set(allowed);
  return refs.flatMap(({ userIds, ...ref }) => {
    const before = ref.dependencyVersionIds.flatMap(id => previous.get(id) ?? []);
    const universal = before.some(scope => scope.organizationIds === null);
    const futureOrganizations = ref.organizationIds === null && universal;
    const previousIds = new Set(before.flatMap(scope => scope.organizationIds ?? []));
    const previousScope = ref.organizationIds ?? (universal ? currentOrganizations : [...previousIds]);
    const affected = previousScope.filter(id => !retained.has(id) && (universal || previousIds.has(id)));
    const oldUsers = new Set(before.flatMap(scope => scope.userIds ?? []));
    const retainedUsers = new Set(proposedUsers ?? oldUsers);
    const lostUsers = new Set<string>();
    // A personal grant on either side can intersect an organization grant on the other side.
    const lostOrganization = universal || [...previousIds].some(id => !retained.has(id));
    const exposedOrganization = ref.organizationIds === null || ref.organizationIds.some(id => !retained.has(id));
    if (exposedOrganization) for (const id of oldUsers) if (!retainedUsers.has(id)) lostUsers.add(id);
    for (const id of userIds ?? []) if (!retainedUsers.has(id) && (lostOrganization || oldUsers.has(id))) lostUsers.add(id);
    return affected.length || futureOrganizations || lostUsers.size ? [
      { ...ref, organizationIds: affected, ...(lostUsers.size && { userIds: [...lostUsers] }),
        reason: "organization" as const, ...(futureOrganizations && { futureOrganizations }) },
    ] : [];
  });
}
