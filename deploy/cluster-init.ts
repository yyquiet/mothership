/** Registers the Compose node without overwriting existing pool policies or capacity. */
const env = process.env;
async function api(path: string, method = "GET", body?: object) {
  const response = await fetch(new URL(path, env.CLUSTER_URL), {
    method, headers: { Authorization: `Bearer ${env.CLUSTER_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Cluster ${method} ${path}: HTTP ${response.status}`);
  return response.json();
}
const poolId = env.CLUSTER_POOL!;
const nodeId = env.NODE_ID!;
const policy = await api("/api/v2/platform/default-pool", "POST", { pool_id: poolId });
if (policy.scheduling_mode !== "count" || policy.default_lease_seconds !== 2592000 ||
    policy.max_lease_seconds !== 94608000 || policy.default_max_sandboxes !== 10)
  throw new Error("Unexpected default pool policy");
await api("/api/v1/pools/" + encodeURIComponent(poolId), "PUT", { name: "内置池" });
const servers = await api("/api/v1/servers") as { id: string; poolId: string; baseUrl: string; workspaceRoot: string }[];
const current = servers.find((server) => server.id === nodeId);
const connection = { base_url: env.NODE_URL, api_key: env.NODE_KEY, workspace_root: "/workspace" };
// An existing binding may own persistent files. Redirecting its node would strand those files.
if (current && (current.poolId !== poolId || current.baseUrl !== connection.base_url || current.workspaceRoot !== connection.workspace_root))
  throw new Error("Registered node location differs; verify and migrate existing workspace data first");
const serverPath = "/api/v1/servers/" + encodeURIComponent(nodeId);
if (current) await api(serverPath, "PUT", { name: "内置节点", api_key: env.NODE_KEY });
else await api("/api/v1/servers", "POST", {
  ...connection, id: nodeId, pool_id: poolId, name: "内置节点", max_sandboxes: 10,
});
const health = await api(serverPath + "/health-check", "POST") as { healthStatus: string };
if (health.healthStatus !== "healthy") throw new Error("Registered OpenSandbox node is not healthy");
console.info("Cluster pool and node are ready.");

export {};
