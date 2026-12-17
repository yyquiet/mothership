import type { SkillImportResult, SkillInspection } from "../contracts";

export type ResultRow = { name: string; requestId?: string; result: SkillImportResult };

/** A receipt belongs to the attempted import. Package IDs belong to one inspection only. */
export function retrySelections(preview: SkillInspection, failed: ResultRow[]) {
  const current = new Map(preview.packages.map(item => [item.name, item]));
  const ids: string[] = [];
  for (const { name, result } of failed) {
    const item = current.get(name);
    if (result.status !== "failed" || !item || item.unchanged || result.reinspectionRequired) return;
    ids.push(item.id);
  }
  return ids;
}

/** Older servers label a failed root package by the archive path, even after a named import. */
export function retryPreview(record: SkillInspection, names: string[] | undefined, paths: string[]): SkillInspection {
  if (!names) return record;
  const archive = paths.length === 1 && /\.zip$/i.test(paths[0]) ? paths[0] : undefined;
  return { ...record,
    packages: record.packages.filter(item => names.includes(item.name)),
    failures: record.failures.filter(item => names.includes(item.name) ||
      (names.length === 1 && !record.packages.length && item.name === archive)),
  };
}
