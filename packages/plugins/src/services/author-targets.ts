import type { PluginSubmission } from "../../contracts";

/** Reuses only this author's metadata after rechecking current maintenance; this list grants no publication permission. */
export async function authorTargets(
  records: PluginSubmission[],
  target: (packageName: string) => Promise<{ resourceId: string | null; highest: string | null }>,
) {
  const groups = new Map<string, PluginSubmission[]>();
  for (const record of records) groups.set(record.packageName, [...(groups.get(record.packageName) ?? []), record]);
  const result = [];
  for (const [packageName, rows] of groups) {
    let current;
    try { current = await target(packageName); }
    catch (error) {
      if ((error as { status?: number }).status === 403) continue;
      throw error;
    }
    const record = rows.find(row => row.status === "published") ?? rows[0]!;
    result.push({ ...current, packageName, name: record.name, recordId: record.id,
      pendingId: rows.find(row => row.status === "pending")?.id ?? null,
      definition: record.definition });
  }
  return result;
}
