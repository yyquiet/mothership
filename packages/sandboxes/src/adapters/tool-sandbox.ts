import { z } from "zod";
import { poolPurpose } from "../services/runtime-policy";
import { ClusterError } from "./cluster";
import { createRuntimeClient } from "./runtime";

const allocationSchema = z.object({
  sandbox_id: z.string(), server_id: z.string(), pool_id: z.string(), provider_sandbox_id: z.string().min(1).nullable(),
  state: z.enum(["creating", "uncertain", "active", "releasing", "released", "expired", "failed"]),
  expires_at: z.number().int().nonnegative().max(8640000000000000).nullable(),
});
const protocolHeaders = ["accept", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id", "x-mothership-runner-key"];
const responseHeaders = ["content-type", "mcp-protocol-version", "mcp-session-id", "retry-after"];

/** Generic Cluster allocation for a tool sandbox with no workspace mounts. */
export type ToolSandboxAllocation = {
  id: string;
  providerId: string | null;
  state: z.infer<typeof allocationSchema>["state"];
  expiresAt: Date | null;
};

/** Launches and accesses an isolated application service in the platform tool pool. */
export type ToolSandboxRuntime = {
  launch(input: { id: string; image: string; entrypoint: string[]; environment: Record<string, string> }): Promise<ToolSandboxAllocation>;
  get(id: string): Promise<ToolSandboxAllocation | null>;
  forward(allocation: ToolSandboxAllocation, input: {
    port: number; path: string; method: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal | null;
  }): Promise<Response>;
  remove(id: string): Promise<boolean>;
};

const segment = (value: string) => {
  // oxlint-disable-next-line no-control-regex -- 资源路径段不允许 C0 控制字符。
  if (!value || [".", ".."].includes(value) || /[/\\\x00-\x1f]/.test(value)) throw new ClusterError(true, 400);
  return encodeURIComponent(value);
};

function pickHeaders(input: HeadersInit | undefined, names: string[]) {
  const headers = new Headers(input), result = new Headers();
  for (const name of names) {
    const value = headers.get(name);
    if (value !== null) result.set(name, value);
  }
  return result;
}

/** Keeps Cluster authentication private and never allocates a tool in a workspace pool. */
export function createToolSandboxRuntime(options: {
  url: URL; key: string; poolId: string; cpu?: number; memoryMb?: number; diskGb?: number; leaseSeconds?: number;
}): ToolSandboxRuntime {
  const request = (path: string, init: RequestInit = {}, management = true) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + options.key);
    if (management) headers.set("Content-Type", "application/json");
    return fetch(new URL(path, options.url), {
      ...init, headers, redirect: "error", signal: management ? AbortSignal.timeout(15_000) : init.signal,
    }).catch(() => { throw new ClusterError(false); });
  };
  const runtime = createRuntimeClient(request);
  const path = (id: string) => "/api/v2/sandboxes/" + segment(id);
  const parse = async (response: Response, id: string) => {
    const parsed = allocationSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success || parsed.data.sandbox_id !== id || parsed.data.pool_id !== options.poolId) throw new ClusterError(false);
    const { state, provider_sandbox_id, expires_at } = parsed.data;
    return { id, state, providerId: provider_sandbox_id, expiresAt: expires_at === null ? null : new Date(expires_at) };
  };

  return {
    async launch(input) {
      const pool = (await runtime.pools()).find(({ id }) => id === options.poolId);
      if (!pool || poolPurpose(pool.tags) !== "tool") throw new ClusterError(true, 409);
      const response = await request("/api/v2/pools/" + segment(options.poolId) + "/sandboxes", {
        method: "POST",
        body: JSON.stringify({ sandbox_id: input.id,
          lease_seconds: options.leaseSeconds,
          resources: { cpu: options.cpu ?? 0.5, memoryMb: options.memoryMb ?? 512, diskGb: options.diskGb ?? 1,
            gpuCount: 0, environment: input.environment },
          sandbox: { image: { uri: input.image }, entrypoint: input.entrypoint } }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        throw new ClusterError(["INVALID_REQUEST", "NO_CAPACITY", "CREATE_FAILED", "NOT_FOUND"].includes(code), response.status);
      }
      return parse(response, input.id);
    },
    async get(id) {
      const response = await request(path(id));
      if (response.status === 404 && (await response.json().catch(() => null))?.error?.code === "NOT_FOUND") return null;
      if (!response.ok) throw new ClusterError(false);
      return parse(response, id);
    },
    async forward(allocation, input) {
      if (allocation.state !== "active" || !allocation.providerId || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535 ||
        !/^\/(?:[a-zA-Z0-9_-]+\/?)+$/.test(input.path)) throw new ClusterError(true, 400);
      const proxy = "/api/v1/sandboxes/" + segment(allocation.id) + "/proxy/v1/sandboxes/" + segment(allocation.providerId);
      const response = await request(proxy + "/proxy/" + input.port + input.path, {
        method: input.method, headers: pickHeaders(input.headers, protocolHeaders), signal: input.signal, body: input.body,
      }, false);
      return new Response(response.body, { status: response.status, headers: pickHeaders(response.headers, responseHeaders) });
    },
    async remove(id) {
      const response = await request(path(id), { method: "DELETE" });
      if (response.status === 204) return true;
      if (response.status === 404 && (await response.json().catch(() => null))?.error?.code === "NOT_FOUND") return true;
      if (response.status === 202) {
        await response.body?.cancel();
        return false;
      }
      throw new ClusterError(false);
    },
  };
}
