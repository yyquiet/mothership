import { z } from "zod";
import { nodeConnectionOrigin, poolPurpose, runtimePolicies, type RuntimeKind } from "../services/runtime-policy";
import { WorkspaceError } from "../types";

type Requester = (path: string, init?: RequestInit) => Promise<Response>;
const poolsSchema = z.array(z.object({
  id: z.string(), tags: z.array(z.string()).nullable(),
  schedulingMode: z.string(), defaultLeaseSeconds: z.number().nullable(), maxLeaseSeconds: z.number().nullable(),
}));

/** Classifies pre-tags pools once and creates missing defaults without resetting administrator edits. */
export async function ensureBuiltinPool(request: Requester, poolId: string, kind: RuntimeKind = "workspace"): Promise<void> {
  const readPools = async () => {
    const response = await request("/api/v1/pools");
    if (!response.ok) throw new Error("无法读取内置资源池。");
    const result = poolsSchema.safeParse(await response.json());
    if (!result.success) throw new WorkspaceError(502, "Cluster 资源池协议不兼容，请先升级 Cluster。", "SANDBOX_CLUSTER_INCOMPATIBLE");
    return result.data;
  };
  const pools = await readPools();
  for (const pool of pools) {
    if (pool.tags !== null) continue;
    const tags = [runtimePolicies.workspace.tag];
    const response = await request("/api/v1/pools/" + encodeURIComponent(pool.id), { method: "PUT", body: JSON.stringify({ tags }) });
    if (!response.ok) throw new Error("无法标记历史工作台资源池。");
    pool.tags = tags;
  }
  const current = pools.find(pool => pool.id === poolId);
  if (current) {
    if (poolPurpose(current.tags) !== kind) throw new WorkspaceError(409, "内置资源池用途不匹配，请核实部署配置。", "SANDBOX_BUILTIN_POOL_MISMATCH");
    return;
  }
  const policy = runtimePolicies[kind];
  let accepted = false;
  try {
    accepted = (await request("/api/v1/pools", {
      method: "POST",
      body: JSON.stringify({ id: poolId, name: "内置池", tags: [policy.tag], scheduling_mode: "count",
        default_lease_seconds: policy.leaseSeconds, max_lease_seconds: policy.maxLeaseSeconds }),
    })).ok;
  } catch { /* A concurrent initializer or lost reply may already have created the same default. */ }
  if (!accepted && poolPurpose((await readPools()).find(pool => pool.id === poolId)?.tags ?? null) !== kind)
    throw new Error("无法初始化内置资源池。");
}

interface BuiltinPoolOptions {
  url: URL;
  key: string;
  poolId: string;
  kind?: RuntimeKind;
}

const requester = (options: BuiltinPoolOptions): Requester => (path, init) => fetch(new URL(path, options.url), {
  ...init, headers: { Authorization: "Bearer " + options.key, "Content-Type": "application/json" },
  redirect: "error", signal: AbortSignal.timeout(15000),
});

/** Applies business-owned bootstrap policy through generic Cluster CRUD. */
export async function initializeBuiltinPool(options: BuiltinPoolOptions): Promise<void> {
  await ensureBuiltinPool(requester(options), options.poolId, options.kind);
}

/** Creates the configured default node once; persisted edits take precedence on subsequent deployments. */
export async function initializeBuiltinResources(options: BuiltinPoolOptions & {
  nodeId: string; nodeUrl: string; nodeKey: string; workspaceRoot: string;
}): Promise<void> {
  await initializeBuiltinPool(options);
  const request = requester(options);
  const api = async (path: string, method = "GET", body?: object) => {
    const response = await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error("无法初始化内置节点：HTTP " + response.status);
    return response.json();
  };
  const nodesSchema = z.array(z.object({ id: z.string(), poolId: z.string(), baseUrl: z.string() }));
  let nodes = nodesSchema.parse(await api("/api/v1/servers"));
  let current = nodes.find(node => node.id === options.nodeId);
  if (!current) {
    const origin = nodeConnectionOrigin(options.nodeUrl);
    if (!origin) throw new WorkspaceError(400, "内置节点连接地址无效。", "SANDBOX_BUILTIN_NODE_ADDRESS_INVALID");
    if (nodes.some(node => nodeConnectionOrigin(node.baseUrl) === origin))
      throw new WorkspaceError(409, "内置节点连接地址已登记，请核实节点标识和部署配置。", "SANDBOX_BUILTIN_NODE_DUPLICATE");
    try {
      await api("/api/v1/servers", "POST", { id: options.nodeId, pool_id: options.poolId, name: runtimePolicies[options.kind ?? "workspace"].nodeName,
        base_url: options.nodeUrl, api_key: options.nodeKey, workspace_root: options.workspaceRoot, max_sandboxes: 10 });
    } catch {
      nodes = nodesSchema.parse(await api("/api/v1/servers"));
      current = nodes.find(node => node.id === options.nodeId);
      if (!current) throw new Error("无法初始化内置节点。");
    }
  }
  if (current && current.poolId !== options.poolId) {
    const pools = poolsSchema.parse(await api("/api/v1/pools"));
    if (poolPurpose(pools.find(pool => pool.id === current.poolId)?.tags ?? null) !== (options.kind ?? "workspace"))
      throw new WorkspaceError(409, "内置节点用途不匹配，请核实部署配置。", "SANDBOX_BUILTIN_NODE_MISMATCH");
  }
  const health = z.object({ healthStatus: z.string() }).parse(await api("/api/v1/servers/" + encodeURIComponent(options.nodeId) + "/health-check", "POST"));
  if (health.healthStatus !== "healthy") throw new Error("内置节点健康检查未通过。");
}
