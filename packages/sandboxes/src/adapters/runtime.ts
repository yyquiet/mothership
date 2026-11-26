import { z } from "zod";
import { ClusterError } from "./cluster";

const name = z.string().min(1);
const quota = z.number().finite().nonnegative().nullable();
const resources = z.object({ cpu: quota, memoryMb: quota, diskGb: quota });
const pool = z.object({
  id: name,
  name,
  status: name,
  schedulingMode: z.enum(["count", "resources"]),
  defaultLeaseSeconds: z.number().int().positive().nullable(),
  maxLeaseSeconds: z.number().int().positive().nullable(),
});
const node = z.object({
  id: name,
  poolId: name,
  name,
  status: name,
  healthStatus: name,
  baseUrl: z.string(),
  workspaceRoot: name,
  createdAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative().optional(),
  transportMode: z.enum(["direct", "tunnel"]).default("direct"),
  routeHost: name.nullish(),
  maxSandboxes: quota,
  cpuCapacity: quota,
  memoryCapacityMb: quota,
  diskCapacityGb: quota,
});
const binding = z.object({
  sandbox_id: name,
  created_at: z.number().int().nonnegative().optional(),
  provider_sandbox_id: name.nullable(),
  state: name,
  expires_at: quota,
  resources: resources.nullable(),
});
const native = z.object({
  provider_sandbox_id: name,
  state: name.nullable(),
  expires_at: z.string().nullable(),
  resources: resources.nullable(),
});
export type Pool = z.infer<typeof pool>;
export type RuntimeNode = z.infer<typeof node>;
type Requester = (path: string, init?: RequestInit) => Promise<Response>;
const part = (id: string) => {
  if (!id || id === "." || id === ".." || /[\\/\\\\\u0000-\u001f]/.test(id)) throw new ClusterError(false, 400);
  return encodeURIComponent(id);
};

/** Projects service responses to allowlisted fields and consumes every native inventory page. */
export function createRuntimeClient(request: Requester) {
  async function read<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
    const response = await request(path, init);
    if (!response.ok) throw new ClusterError(false, response.status);
    const result = schema.safeParse(await response.json().catch(() => null));
    if (!result.success) throw new ClusterError(false);
    return result.data;
  }
  return {
    async initialize(id: string) {
      await read("/api/v2/platform/default-pool", z.object({ pool_id: name, scheduling_mode: z.literal("count") }), {
        method: "POST",
        body: JSON.stringify({ pool_id: id }),
      });
    },
    pools: () => read("/api/v1/pools", z.array(pool)),
    nodes: (poolId: string) => read("/api/v1/servers?pool_id=" + part(poolId), z.array(node)),
    node: (id: string) => read("/api/v1/servers/" + part(id), node),
    async runningProvider(instanceId: string, providerId: string) {
      const r = await read(
        "/api/v1/sandboxes/" + part(instanceId) + "/proxy/v1/sandboxes/" + part(providerId),
        z.object({ id: name, status: z.object({ state: name }) }),
      );
      return r.id === providerId && r.status.state.toLowerCase() === "running";
    },
    async inventory(id: string, includeNative = true) {
      const bindings: z.infer<typeof binding>[] = [];
      const unbound: z.infer<typeof native>[] = [];
      for (let page = 1; ; page++) {
        const result = await read(
          "/api/v1/sandbox-allocations?server_id=" + part(id) + "&pageSize=200&page=" + page,
          z.object({ items: z.array(binding), total: z.number().int().nonnegative() }),
        );
        bindings.push(...result.items);
        if (page * 200 >= result.total) break;
      }
      for (let page = 1; includeNative; page++) {
        const result = await read(
          "/api/v1/servers/" + part(id) + "/unbound-sandboxes?pageSize=200&page=" + page,
          z.object({ items: z.array(native), hasNextPage: z.boolean() }),
        );
        unbound.push(...result.items);
        if (!result.hasNextPage) break;
      }
      return { bindings, unbound };
    },
    async mutate(path: string, method: string, input?: Record<string, unknown>) {
      const response = await request("/api/v1/" + path, {
        method,
        body: input === undefined ? undefined : JSON.stringify(input),
      });
      if (!response.ok) throw new ClusterError(false, response.status);
    },
    async cleanup(nodeId: string, workspaceId: string, image: string) {
      const response = await request("/api/v2/servers/" + part(nodeId) + "/workspaces/" + part(workspaceId) + "/data", {
        method: "DELETE",
        body: JSON.stringify({ image }),
      });
      if (response.status === 204) return true;
      if (response.status === 202) return false;
      throw new ClusterError(false, response.status);
    },
  };
}

export type RuntimeClient = ReturnType<typeof createRuntimeClient>;
