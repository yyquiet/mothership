import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { McpTestReport } from "../contracts";

export type TestReport = McpTestReport & { requestId?: string };

/** The identity-scoped report cache owns the receipt. A status GET never supplies its own trace. */
export async function readReport(client: QueryClient, key: QueryKey, api: BrowserApi, path: string, signal: AbortSignal) {
  const report = await api<McpTestReport | null>(path, "GET", undefined, signal);
  if (!report) return null;
  const prior = client.getQueryData<TestReport | null>(key);
  const same = prior && prior.attemptId === report.attemptId && prior.revision === report.revision;
  if (same && prior.state !== "running" && report.state === "running") return prior;
  return { ...report, requestId: same ? prior.requestId : undefined };
}

/** Do not let an in-flight poll replace the terminal result, or a late POST replace a newer attempt. */
export async function submitTest(client: QueryClient, key: QueryKey, api: BrowserApi, path: string, revision?: number) {
  const previous = client.getQueryData<TestReport | null>(key);
  const { data, requestId } = await api.receipt<McpTestReport>(path, "POST", revision === undefined ? undefined : { revision });
  if (revision !== undefined && revision !== data.revision) return;
  await client.cancelQueries({ queryKey: key, exact: true });
  client.setQueryData<TestReport | null>(key, current => {
    if (current && current.attemptId !== previous?.attemptId && current.attemptId !== data.attemptId &&
        Date.parse(current.updatedAt) >= Date.parse(data.updatedAt)) return current;
    return { ...data, requestId };
  });
}
