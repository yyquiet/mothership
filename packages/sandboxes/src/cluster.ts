import { resourceKey } from "./resource-key";
import { relayKey } from "./relay-key";

const clusterStates = ["creating", "uncertain", "active", "releasing", "released", "expired", "failed"] as const;
type ClusterState = "creating" | "uncertain" | "active" | "releasing" | "released" | "expired" | "failed";
export interface Allocation { state: ClusterState; providerId: string | null; expiresAt: Date | null }
export interface Cluster {
  create(input: { instanceId: string; workspaceId: string; image: string; persistent: boolean }): Promise<Allocation>;
  get(instanceId: string): Promise<Allocation | null>;
  remove(instanceId: string): Promise<boolean>;
}
export class ClusterError extends Error {
  constructor(readonly definitive: boolean) { super("Sandbox cluster request failed"); }
}

/** Creates the resource-mode client; secrets are sent only to the configured Cluster endpoint. */
export function createCluster(options: {
  url: URL; key: string; poolId: string; cpu: number; memoryMb: number; diskGb: number; relaySecret: string; leaseSeconds?: number; resourceOrigin?: URL;
}): Cluster {
  const request = async (path: string, init?: RequestInit) => {
    return fetch(new URL(path, options.url), {
      ...init, headers: { Authorization: `Bearer ${options.key}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15_000), redirect: "error",
    });
  };
  const parse = async (response: Response): Promise<Allocation> => {
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("state" in result) ||
      !clusterStates.some((state) => state === result.state) || !("provider_sandbox_id" in result) ||
      (result.provider_sandbox_id !== null && typeof result.provider_sandbox_id !== "string") ||
      !("expires_at" in result) || (result.expires_at !== null && typeof result.expires_at !== "number"))
      throw new ClusterError(false);
    return {
      state: result.state as ClusterState, providerId: result.provider_sandbox_id,
      expiresAt: result.expires_at === null ? null : new Date(result.expires_at),
    };
  };
  const path = (id: string) => `/api/v2/sandboxes/${encodeURIComponent(id)}`;
  return {
    async create({ instanceId, workspaceId, image, persistent }) {
      const response = await request(`/api/v2/pools/${encodeURIComponent(options.poolId)}/sandboxes`, {
        method: "POST", body: JSON.stringify({
          sandbox_id: instanceId, lease_seconds: options.leaseSeconds,
          resources: {
            cpu: options.cpu, memoryMb: options.memoryMb, diskGb: options.diskGb, gpuCount: 0,
            environment: {
              MOTHERSHIP_RELAY_KEY: relayKey(options.relaySecret, instanceId),
              ...(options.resourceOrigin ? {
                MOTHERSHIP_RESOURCE_ORIGIN: options.resourceOrigin.origin,
                MOTHERSHIP_RESOURCE_TOKEN: resourceKey(options.relaySecret, instanceId),
              } : {}),
            },
            volumes: persistent ? [{ name: "dsh-home", source: `mothership/${workspaceId}`, target: "/data" }] : undefined,
          },
          // OpenSandbox requires the command explicitly even when the image defines ENTRYPOINT.
          sandbox: { image: { uri: image }, entrypoint: ["node", "/opt/mothership/relay.mjs"] },
        }),
      });
      if (!response.ok) throw new ClusterError(response.status >= 400 && response.status < 500);
      return parse(response);
    },
    async get(id) {
      const response = await request(path(id));
      if (response.status === 404) return null;
      if (!response.ok) throw new ClusterError(false);
      return parse(response);
    },
    async remove(id) {
      const response = await request(path(id), { method: "DELETE" });
      if (response.status === 204 || response.status === 404) return true;
      if (response.status === 202) return false;
      throw new ClusterError(false);
    },
  };
}
