import type { PluginDefinition, PluginSubmission } from "../../contracts";

/** Reuses only this author's metadata after rechecking current maintenance; this list grants no publication permission. */
export async function authorTargets(
  records: PluginSubmission[],
  target: (packageName: string) => Promise<{ resourceId: string | null; highest: string | null }>,
  publication?: (resourceId: string) => Promise<{ name: string; definition: PluginDefinition } | null>,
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
    const published = current.resourceId && publication ? await publication(current.resourceId) : null;
    result.push({ ...current, packageName, name: published?.name ?? record.name, recordId: record.id,
      pendingId: rows.find(row => row.status === "pending")?.id ?? null,
      definition: published?.definition ?? record.definition });
  }
  return result;
}
