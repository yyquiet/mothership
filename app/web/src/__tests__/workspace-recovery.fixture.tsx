import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@mothership/api/client";
import { PermissionContext, ThemeProvider } from "@mothership/ui";
import { selectLanguage } from "@mothership/ui/i18n";
import { RuntimePage } from "@mothership/sandboxes/web";

const items = ["林悦", "陈思远", "周明", "Alex Brown"].map((memberName, i) => ({
  id: String(i), instanceId: "instance-" + i, providerId: "78763bc" + i, memberName,
  poolId: i < 3 ? "default" : "dev", poolName: i < 3 ? "默认池" : "研发池",
  nodeId: String(Math.max(i, 1)), nodeName: ["节点 A", "节点 A", "节点 B", "节点 C"][i],
  organizationName: i < 3 ? "产品中心" : "Engineering",
}));
const params = new URLSearchParams(location.search);
const calls: string[] = [];
Object.assign(window, { calls, selectLanguage });
selectLanguage("zh-CN");

async function api<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  if (path.endsWith("/pools")) return [] as T;
  calls.push(method + " " + path);
  if (path.endsWith("/recovery-candidates"))
    return { items: params.has("empty") ? [] : items, incomplete: params.has("partial") ? ["Offline"] : [], poolCount: 2, nodeCount: 3 } as T;
  const id = path.split("/")[4];
  if (path.endsWith("/start") && method === "POST" && (body as { instanceId: string }).instanceId === "instance-" + id) {
    if (id === "3" && calls.filter(line => line.endsWith(path)).length === 1)
      throw new ApiError(409, "", "SANDBOX_STATE_CHANGED", "test-trace");
    return { changed: true } as T;
  }
  if (path.includes("/readiness?instanceId=instance-" + id)) {
    if (params.has("timeout")) {
      if (!signal) throw new Error("Missing readiness deadline");
      return new Promise<T>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    const probe = calls.filter(line => line.endsWith(path)).length;
    if (id === "2" && probe === 1) throw new ApiError(502, "", "SANDBOX_RUNTIME_REQUEST_FAILED", "probe-timeout");
    if (id === "2" && probe === 2) throw new TypeError("Network unavailable");
    if (id === "1") throw new ApiError(403, "", "SANDBOX_ADMIN_REQUIRED", "probe-denied");
    return { ready: true } as T;
  }
  throw new Error("Unexpected call");
}

createRoot(document.getElementById("root")!).render(<ThemeProvider>
  <QueryClientProvider client={new QueryClient()}>
    <PermissionContext.Provider value={{ "pool.read":"all", "node.read":"all", "node.manage":"all", "pool.manage":"all",
      ...(!params.has("denied") && { "node.recover":"all" as const }) }}>
      <RuntimePage api={api} kind={params.has("tool") ? "tool" : "workspace"}/>
    </PermissionContext.Provider>
  </QueryClientProvider>
</ThemeProvider>);
