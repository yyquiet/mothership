import type { OrganizationIds } from "../../contracts";

/** Intersects proposed losses with each pin's previous grants, including future universal recipients. */
export async function organizationImpact<Ref extends { organizationIds: OrganizationIds; dependencyVersionIds: string[] }>(
  refs: Ref[], allowed: string[], previous: Map<string, OrganizationIds>, activeOrganizationIds: () => Promise<string[]>,
) {
  const wasUniversal = (ref: Ref) => ref.dependencyVersionIds.some((id) => previous.get(id) === null);
  const currentOrganizations = refs.some(ref => ref.organizationIds === null && wasUniversal(ref)) ? await activeOrganizationIds() : [];
  const retained = new Set(allowed);
  return refs.flatMap((ref) => {
    const before = ref.dependencyVersionIds.map((id) => previous.get(id));
    const scope = ref.organizationIds;
    const universal = wasUniversal(ref);
    const futureOrganizations = scope === null && universal;
    const previousIds = new Set(before.flatMap((ids) => ids ?? []));
    const previousScope = scope ?? (universal ? currentOrganizations : [...previousIds]);
    const affected = previousScope.filter((id) => !retained.has(id) && (universal || previousIds.has(id)));
    return affected.length || futureOrganizations ? [
      { ...ref, organizationIds: affected, reason: "organization" as const, ...(futureOrganizations && { futureOrganizations }) },
    ] : [];
  });
}
