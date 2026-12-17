import { msg } from "../../locale.mjs";
/** Projects the full selection independently of search, preserving unavailable historical entries. */
export function selectedAuthorComponents(selection, sources, previous) {
  return Object.entries(selection).flatMap(([projectId, ids]) => ids.map(id => {
    const source = sources[projectId], old = previous?.items?.find(row => row.id === id);
    const current = source?.components?.items.find(row => row.id === id);
    return { ...old, ...current, id, projectId, name: current?.name ?? old?.name ?? id,
      packageName: current?.packageName ?? source?.packageName, packageVersion: current?.packageVersion ?? source?.packageVersion,
      previousVersion: old?.packageVersion, missing: !current };
  }));
}

/** Source validation and full-context validation have deliberately different success labels. */
export function authorSourceCheckState({ source, issue, busy, checked }) {
  if (busy) return { label: msg("checking2"), kind: "warning" };
  if (issue) return { label: msg("failed2"), kind: "error" };
  if (!source) return { label: msg("incomplete"), kind: "warning" };
  return { label: checked ? msg("fullBundleChecksPassed") : msg("basicChecksPassed"), kind: "success" };
}

/** A full Bundle check proves only its frozen members, never another scanned source or unselected entry. */
export function authorSourceIsChecked(chosen, projectId, entryIds) {
  if (!chosen) return false;
  const composition = chosen.composition ?? chosen.compositionInput?.sources;
  if (!composition) return chosen.projectId === projectId;
  const included = composition.find(row => row.projectId === projectId);
  return !!included && entryIds.every(id => included.entryIds.includes(id));
}
