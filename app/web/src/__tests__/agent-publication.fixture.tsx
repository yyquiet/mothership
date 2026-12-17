import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PermissionContext, ThemeProvider, type BrowserApi } from "@mothership/ui";
import { AgentsPage } from "@mothership/agents/web";
import type { AgentDefinition, AgentDraft } from "@mothership/agents/contracts";
import type { SystemResourceEntry } from "@mothership/publications/contracts";

type Entry = SystemResourceEntry<AgentDraft, AgentDefinition>;
let entry: Entry = {
  id: "agent-fixture", kind: "agent", key: "publication-fixture", name: "发布流程验收", enabled: true,
  organizationIds: [], revision: 1, currentVersionId: null, updatedAt: "2026-12-06T00:00:00Z", versions: [],
  draft: { name: "发布流程验收", revision: 1, definition: {
    description: "抽屉中的发布确认", instructions: "保留用户输入并检查发布确认。", skills: [], mcp: [], knowledge: [],
  } },
};

/** Replaces only HTTP storage; the page, queries, forms and overlays remain real. */
const api: BrowserApi = Object.assign(async <T,>(path: string, method = "GET", body?: unknown): Promise<T> => {
  let result: unknown;
  if (path === "/api/agents" && method === "GET") result = [structuredClone(entry)];
  else if (["/api/skills", "/api/mcp", "/api/knowledge", "/api/organizations"].includes(path)) result = [];
  else if (path.endsWith("/publish-check")) {
    await new Promise(resolve => setTimeout(resolve, 300));
    result = { issues: new URLSearchParams(location.search).has("blocked") ? ["依赖检查未通过"] : [] };
  } else if (path === "/api/agents" && method === "POST" || path.endsWith("/draft") && method === "PUT") {
    const values = body as { name: string; key?: string; definition: AgentDraft };
    entry = { ...entry, name: values.name, key: values.key ?? entry.key, revision: entry.revision + 1,
      draft: { name: values.name, definition: values.definition, revision: entry.revision + 1 } };
    result = structuredClone(entry);
  } else if (path.endsWith("/publish") && method === "POST") {
    const version = { id: "version-fixture", resourceId: entry.id, number: 1, name: entry.name,
      definition: entry.draft!.definition, notes: (body as { notes: string }).notes,
      publishedAt: "2026-12-06T00:00:00Z", withdrawnAt: null };
    entry = { ...entry, draft: null, currentVersionId: version.id, revision: entry.revision + 1, versions: [version] };
    result = version;
  } else throw new Error(`Unexpected fixture request: ${method} ${path}`);
  return result as T;
}, { receipt: async () => { throw new Error("Unexpected receipt request"); }, page: async () => { throw new Error("Unexpected paginated request"); }, raw: async (): Promise<Response> => { throw new Error("Unexpected raw fixture request"); } });

createRoot(document.getElementById("root")!).render(<ThemeProvider>
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <PermissionContext.Provider value={{ "agent.read": "all", "agent.write": "all", "agent.publish": "all",
      "skill.read": "all", "mcp.read": "all", "knowledge.read": "all" }}>
      <AgentsPage api={api}/>
    </PermissionContext.Provider>
  </QueryClientProvider>
</ThemeProvider>);
