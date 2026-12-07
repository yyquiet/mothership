import { publicCompositionIssues } from "@mothership/plugins/diagnostics";

/** Collects only classified build diagnoses; identity/transport failures abort and reach the caller's session cleanup. */
export async function readAuthorSources(projects, load, signal) {
  const sources = {}, issues = [];
  for (const row of projects.slice(0, 32)) {
    signal.throwIfAborted();
    try { sources[row.id] = await load(row.id, signal); }
    catch (error) {
      signal.throwIfAborted();
      const classified = publicCompositionIssues([{ scope: "source", projectId: row.id, code: error?.code, location: error?.location, diagnostic: error?.diagnostic }]);
      if ([401, 403].includes(error?.status) || !classified.length) throw error;
      issues.push(...classified);
    }
  }
  return { sources, issues };
}
