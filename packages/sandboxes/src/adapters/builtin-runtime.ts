import { z } from "zod";
import { WorkspaceError } from "../types";

type Requester = (path: string, init?: RequestInit) => Promise<Response>;
const policy = { scheduling_mode: "count", default_lease_seconds: 2592000, max_lease_seconds: 94608000 };

/** Owns Mothership's built-in pool policy; Cluster receives ordinary resource configuration. */
export async function ensureBuiltinPool(request: Requester, poolId: string): Promise<void> {
  const readPools = async () => {
    const response = await request("/api/v1/pools");
    if (!response.ok) throw new Error("无法读取内置资源池。");
    return z.array(z.object({ id: z.string(), schedulingMode: z.string(),
      defaultLeaseSeconds: z.number().nullable(), maxLeaseSeconds: z.number().nullable() })).parse(await response.json());
  };
  const pools = await readPools();
  const current = pools.find(pool => pool.id === poolId);
  if (current && current.schedulingMode !== "count") throw new WorkspaceError(409, "内置资源池必须配置为数量模式。");
  if (current?.defaultLeaseSeconds === policy.default_lease_seconds && current.maxLeaseSeconds === policy.max_lease_seconds) return;
  let accepted = false;
  try {
    accepted = (await request(current ? "/api/v1/pools/" + encodeURIComponent(poolId) : "/api/v1/pools", {
      method: current ? "PUT" : "POST",
      body: JSON.stringify(current ? policy : { id: poolId, name: "内置池", ...policy }),
    })).ok;
  } catch { /* Another initializer or a lost reply may already have established this policy. */ }
  if (!accepted) {
    const observed = (await readPools()).find(pool => pool.id === poolId);
    if (observed?.schedulingMode === "count" && observed.defaultLeaseSeconds === policy.default_lease_seconds && observed.maxLeaseSeconds === policy.max_lease_seconds) return;
    throw new Error("无法初始化内置资源池。");
  }
}

/** Configures the built-in pool from deployment tooling without coupling Cluster to this application. */
export async function initializeBuiltinPool(options: { url: URL; key: string; poolId: string }): Promise<void> {
  await ensureBuiltinPool((path, init) => fetch(new URL(path, options.url), {
    ...init, headers: { Authorization: `Bearer ${options.key}`, "Content-Type": "application/json" },
    redirect: "error", signal: AbortSignal.timeout(15000),
  }), options.poolId);
}

/** Registers the built-in node using application policy and the operator's explicit connection. */
export async function initializeBuiltinResources(options: {url: URL; key: string; poolId: string; nodeId: string; nodeUrl: string; nodeKey: string; workspaceRoot: string}): Promise<void> {
  await initializeBuiltinPool(options);
  const api = async (path: string, method = "GET", body?: object) => {
    const response = await fetch(new URL(path, options.url), {method,
      headers:{Authorization:`Bearer ${options.key}`,"Content-Type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error("无法初始化内置节点：HTTP " + response.status);
    return response.json();
  };
  await api("/api/v1/pools/"+encodeURIComponent(options.poolId),"PUT",{name:"内置池"});
  const nodes=z.array(z.object({id:z.string(),poolId:z.string(),baseUrl:z.string(),workspaceRoot:z.string()})).parse(await api("/api/v1/servers"));
  const current=nodes.find(node=>node.id===options.nodeId);
  if(current&&(current.poolId!==options.poolId||current.baseUrl!==options.nodeUrl||current.workspaceRoot!==options.workspaceRoot))
    throw new WorkspaceError(409,"内置节点位置已变化，请先核实并迁移工作台数据。");
  const path="/api/v1/servers/"+encodeURIComponent(options.nodeId);
  if(current)await api(path,"PUT",{name:"内置节点",api_key:options.nodeKey});
  else await api("/api/v1/servers","POST",{id:options.nodeId,pool_id:options.poolId,name:"内置节点",base_url:options.nodeUrl,api_key:options.nodeKey,workspace_root:options.workspaceRoot,max_sandboxes:10});
  const health=z.object({healthStatus:z.string()}).parse(await api(path+"/health-check","POST"));
  if(health.healthStatus!=="healthy")throw new Error("内置节点健康检查未通过。");
}
