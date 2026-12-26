import type { OrganizationIds } from "../contracts";

/** Disambiguate against the whole directory, not just the currently filtered selection. */
export function organizationGrantLabels(organizations: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();
  for (const { name } of organizations) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(organizations.map(({ id, name }) => [id, counts.get(name) === 1 ? name : `${name} · ${id}`]));
}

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

/** Compare paths independently. Losing even a redundant direct grant changes future access. */
export function grantChanges(previous: { organizationIds: OrganizationIds; userIds?: string[] }, next: OrganizationIds,
  users: string[], known: readonly string[]) {
  const lostUsers = (previous.userIds ?? []).filter(id => !users.includes(id));
  const lostOrganizations = lostOrganizationIds(previous.organizationIds, next, known);
  const lostFuture = previous.organizationIds === null && next !== null;
  const narrowed = lostFuture || lostOrganizations.length > 0 || lostUsers.length > 0;
  const dirty = narrowed || isScopeReduction(next, previous.organizationIds) || users.some(id => !previous.userIds?.includes(id));
  const addedUsers = users.filter(id => !previous.userIds?.includes(id));
  const addedOrganizations = lostOrganizationIds(next, previous.organizationIds, known);
  const gainedFuture = previous.organizationIds !== null && next === null;
  return { dirty, narrowed, lostOrganizations, lostUsers, lostFuture, addedUsers, addedOrganizations, gainedFuture };
}
