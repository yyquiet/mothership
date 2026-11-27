import type { OrganizationIds } from "../contracts";

/** All-to-selected also narrows access for organizations created in the future. */
export function isScopeReduction(previous: OrganizationIds, next: OrganizationIds) {
  if (next === null) return false;
  if (previous === null) return true;
  return previous.some((id) => !next.includes(id));
}

/** Returns existing organizations that will lose access, independently of Agent references. */
export function lostOrganizationIds(previous: OrganizationIds, next: OrganizationIds, known: readonly string[]) {
  if (next === null) return [];
  return (previous ?? known).filter((id) => !next.includes(id));
}
