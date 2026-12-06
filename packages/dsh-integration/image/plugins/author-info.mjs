/** Reuses candidate notes/version only for the explicitly selected resubmission, never an ordinary history/new entry. */
export function authorTargetFields(target, retry) {
  const sameRetry = !!retry && retry.id === target?.recordId;
  return {
    name: target?.name ?? "",
    packageName: target?.packageName ?? "",
    version: sameRetry ? retry.packageVersion : "",
    notes: sameRetry ? retry.notes : "",
    selection: Object.fromEntries((target?.definition?.composition ?? []).map(row => [row.projectId, [...row.entryIds]])),
  };
}

/** Keep IDs structured: native IDs and workspace folder names may themselves contain punctuation. */
export function missingAuthorSources(selection, sources) {
  return Object.entries(selection).flatMap(([projectId, ids]) => !sources[projectId] ? [{ projectId }] :
    ids.filter(entryId => !sources[projectId].components.items.some(row => row.id === entryId)).map(entryId => ({ projectId, entryId })));
}
