import { z } from "zod";
import { createRuntimeClient, type RuntimeClient } from "./runtime";
import { resourceKey } from "./resource-key";
import { relayKey } from "./relay-key";

const clusterStates = ["creating", "uncertain", "active", "releasing", "released", "expired", "failed"] as const;
type ClusterState = (typeof clusterStates)[number];
export interface Allocation {
  nodeId: string;
  poolId: string;
  state: ClusterState;
  providerId: string | null;
  expiresAt: Date | null;
}
export interface Cluster {
  runtime: RuntimeClient;
  create(input: {
    poolId?: string;
    nodeId?: string;
    leaseSeconds?: number;
    cpu?: number;
    memoryMb?: number;
    diskGb?: number;
    instanceId: string;
    workspaceId: string;
    image: string;
    persistent: boolean;
  }): Promise<Allocation>;
  inspectRuntime(id: string, provider: string): Promise<{ state: string; canStart: boolean }>;
  start(id: string, provider: string): Promise<boolean>;
  ready(id: string, provider: string): Promise<boolean>;
  get(instanceId: string): Promise<Allocation | null>;
  forgetReleased(proof: { instanceId: string; providerId: string; poolId: string; nodeId: string }): Promise<void>;
  remove(instanceId: string): Promise<boolean>;
}
type CreateRejection = "NO_SLOT" | "NO_RESOURCES" | "IMAGE_PULL" | "START_FAILED" | "NO_CAPACITY";
function createRejection(code: unknown, reason: unknown): CreateRejection | undefined {
  if (code === "NO_CAPACITY") return reason === "NO_SLOT" || reason === "NO_RESOURCES" ? reason : "NO_CAPACITY";
  if (code === "CREATE_FAILED" && (reason === "IMAGE_PULL" || reason === "START_FAILED")) return reason;
}

export class ClusterError extends Error {
  constructor(
    readonly definitive: boolean,
    readonly status = 502,
    readonly rejection?: CreateRejection,
  ) {
    super("Sandbox cluster request failed");
  }
}

/** Creates the managed lifecycle client; secrets are sent only to the configured Cluster endpoint. */
export function createCluster(options: {
  url: URL;
  key: string;
  poolId: string;
  cpu: number;
  memoryMb: number;
  diskGb: number;
  relaySecret: string;
  leaseSeconds?: number;
  resourceOrigin?: URL;
  /** Immutable initial release hint and a separately configured sandbox-reachable download origin. */
  cloudRelease?: { origin: URL; descriptor: { format: 1; sha256: string; bytes: number; bootstrapApi: number; dshVersion: string } };
  /** Public console origin; never the internal enterprise API endpoint. */
  consoleOrigin?: URL;
}): Cluster {
  const request = async (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${options.key}`);
    headers.set("Content-Type", "application/json");
    return fetch(new URL(path, options.url), {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(15_000),
      redirect: "error",
    }).catch(() => {
      throw new ClusterError(false);
    });
  };
  const allocation = z.object({
    sandbox_id: z.string().min(1),
    pool_id: z.string().min(1),
    server_id: z.string().min(1),
    state: z.enum(clusterStates),
    provider_sandbox_id: z.string().min(1).nullable(),
    expires_at: z.number().int().nonnegative().max(8640000000000000).nullable(),
  });
  const parse = async (response: Response, id: string): Promise<Allocation> => {
    const parsed = allocation.safeParse(await response.json().catch(() => null));
    if (!parsed.success || parsed.data.sandbox_id !== id) throw new ClusterError(false);
    const { pool_id, server_id, state, provider_sandbox_id, expires_at } = parsed.data;
    return {
      poolId: pool_id,
      nodeId: server_id,
      state,
      providerId: provider_sandbox_id,
      expiresAt: expires_at === null ? null : new Date(expires_at),
    };
  };
  const path = (id: string) => `/api/v2/sandboxes/${encodeURIComponent(id)}`;
  const native = (id: string, provider: string) =>
    `/api/v1/sandboxes/${encodeURIComponent(id)}/proxy/v1/sandboxes/${encodeURIComponent(provider)}`;
  return {
    runtime: createRuntimeClient(request),
    async inspectRuntime(id, provider) {
      const response = await request(native(id, provider) + "/runtime", { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new ClusterError(false, response.status);
      const parsed = z.object({ id: z.literal(provider), state: z.string().min(1), canStart: z.boolean() })
        .safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new ClusterError(false);
      return parsed.data;
    },
    async start(id, provider) {
      const response = await request(path(id) + "/start", { method: "POST" });
      if (!response.ok) throw new ClusterError(false, response.status);
      const parsed = z.object({ sandbox_id: z.literal(id), provider_sandbox_id: z.literal(provider),
        state: z.literal("running"), changed: z.boolean() }).safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new ClusterError(false);
      return parsed.data.changed;
    },
    async ready(id, provider) {
      const response = await request(native(id, provider) + "/proxy/3080/__mothership/ready", {
        headers: { "X-Mothership-Relay-Key": relayKey(options.relaySecret, id) },
        signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
      return response.status === 204;
    },
    async create({ instanceId, workspaceId, image, persistent, poolId, nodeId, leaseSeconds, cpu, memoryMb, diskGb }) {
      const response = await request(`/api/v2/pools/${encodeURIComponent(poolId ?? options.poolId)}/sandboxes`, {
        method: "POST",
        body: JSON.stringify({
          sandbox_id: instanceId,
          server_id: nodeId,
          lease_seconds: leaseSeconds ?? options.leaseSeconds,
          resources: {
            cpu: cpu ?? options.cpu,
            memoryMb: memoryMb ?? options.memoryMb,
            diskGb: diskGb ?? options.diskGb,
            gpuCount: 0,
            environment: {
              MOTHERSHIP_RELAY_KEY: relayKey(options.relaySecret, instanceId),
              ...(options.consoleOrigin ? { MOTHERSHIP_CONSOLE_URL: options.consoleOrigin.origin } : {}),
              ...(options.cloudRelease ? {
                MOTHERSHIP_DSH_RELEASE_ORIGIN: options.cloudRelease.origin.origin,
                MOTHERSHIP_DSH_INITIAL_RELEASE: JSON.stringify(options.cloudRelease.descriptor),
                MOTHERSHIP_DSH_INSTANCE_ID: instanceId,
              } : {}),
              ...(options.resourceOrigin
                ? {
                    MOTHERSHIP_RESOURCE_ORIGIN: options.resourceOrigin.origin,
                    MOTHERSHIP_RESOURCE_TOKEN: resourceKey(options.relaySecret, instanceId),
                  }
                : {}),
            },
            volumes: persistent
              ? [{ name: "dsh-home", source: `workspaces/${workspaceId}/data`, target: "/data" }]
              : undefined,
          },
          // OpenSandbox requires the command explicitly even when the image defines ENTRYPOINT.
          sandbox: { image: { uri: image }, entrypoint: ["node", "--disable-sigusr1", "/opt/mothership/bootstrap.mjs"] },
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        const definitive =
          (response.status === 400 && code === "INVALID_REQUEST") ||
          (response.status === 404 && code === "NOT_FOUND") ||
          (response.status === 409 && (code === "NO_CAPACITY" || code === "CREATE_FAILED")) ||
          (response.status === 502 && code === "CREATE_FAILED");
        throw new ClusterError(definitive, response.status, definitive ? createRejection(code, body?.error?.details?.params?.reason) : undefined);
      }
      return parse(response, instanceId);
    },
    async get(id) {
      const response = await request(path(id));
      if (response.status === 404 && (await response.json().catch(() => null))?.error?.code === "NOT_FOUND")
        return null;
      if (!response.ok) throw new ClusterError(false);
      return parse(response, id);
    },
    async forgetReleased(proof) {
      const response = await request(path(proof.instanceId) + "/released-history", { method: "DELETE",
        body: JSON.stringify({ provider_id: proof.providerId, pool_id: proof.poolId, server_id: proof.nodeId }) });
      if (response.status !== 204) throw new ClusterError(false);
    },
    async remove(id) {
      const response = await request(path(id), { method: "DELETE" });
      if (response.status === 204) return true;
      if (response.status === 404 && (await response.json().catch(() => null))?.error?.code === "NOT_FOUND")
        return true;
      if (response.status === 202) return false;
      throw new ClusterError(false);
    },
  };
}
