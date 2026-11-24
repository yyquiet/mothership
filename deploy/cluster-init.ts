/** Registers the Compose node without overwriting existing pool policies or capacity. */
const env = process.env;
async function api(path: string, method = "GET", body?: object) {
  const response = await fetch(new URL(`/api/v1${path}`, env.CLUSTER_URL), {
    method, headers: { Authorization: `Bearer ${env.CLUSTER_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Cluster ${method} ${path}: HTTP ${response.status}`);
  return response.json();
}
const poolId = env.CLUSTER_POOL!;
const nodeId = env.NODE_ID!;
const pools = await api("/pools") as { id: string }[];
if (!pools.some((pool) => pool.id === poolId)) await api("/pools", "POST", {
  id: poolId, name: "Mothership", scheduling_mode: "resources", default_lease_seconds: 86400, max_lease_seconds: 604800,
});
const servers = await api("/servers") as { id: string; poolId: string }[];
const current = servers.find((server) => server.id === nodeId);
if (current && current.poolId !== poolId) throw new Error("Configured node belongs to another pool");
const connection = { base_url: env.NODE_URL, api_key: env.NODE_KEY, workspace_root: "/workspace" };
if (current) await api(`/servers/${nodeId}`, "PUT", connection);
else await api("/servers", "POST", {
  ...connection, id: nodeId, pool_id: poolId, name: "Compose OpenSandbox",
  cpu_capacity: Number(env.NODE_CPU), memory_capacity_mb: Number(env.NODE_MEMORY_MB), disk_capacity_gb: Number(env.NODE_DISK_GB), gpu_capacity: 0,
});
const health = await api(`/servers/${nodeId}/health-check`, "POST") as { healthStatus: string };
if (health.healthStatus !== "healthy") throw new Error("Registered OpenSandbox node is not healthy");
console.info("Cluster pool and node are ready.");

export {};
