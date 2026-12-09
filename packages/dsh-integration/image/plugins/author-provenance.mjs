import { normalizePluginSourceCode } from "@mothership/plugins/source-code";

/** Only a fresh composition has live source locations; imported archives can contain historical hints. */
export function previewSourceProjects(preview) {
  const rows = preview?.compositionInput ? preview.composition ?? [] : preview ? [preview] : [];
  return [...new Map(rows.map(row => [row.projectId, { projectId: row.projectId, packageName: row.packageName }])).values()];
}

/** Confirmation snapshots only checked sources; unavailable Git observations remain nonblocking. */
export function freezePreviewSources(preview, observations) {
  return normalizePluginSourceCode(previewSourceProjects(preview).map(row => observations.find(source => source.projectId === row.projectId && source.packageName === row.packageName) ?? {
    ...row, repository: null, directory: null, commit: null, branch: null, remote: null,
    git: "unreadable", worktree: "unknown", push: "unverified", checkedAt: new Date().toISOString(),
  }));
}
