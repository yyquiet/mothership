import { ClusterApiError, failure, LocalError, readFailure, requestId } from "./errors";
import type { Allocation, SandboxInput } from "./types";

export { ClusterApiError } from "./errors";

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** Cluster uses raw JSON and 204 responses, so this standalone client owns their adaptation. */
export class ClusterClient {
  constructor(
    private readonly key: () => string,
    private readonly unauthorized: () => void,
    private readonly fetchImpl: Fetcher = (input, init) => fetch(input, init),
  ) {}

  /** Send credentials only in the header, handle timeouts and preserve service errors. */
  async request<T = unknown>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
      text?: boolean;
      ifMatch?: string;
      requireNew?: boolean;
      onReceipt?: (id: string | undefined) => void;
      creation?: "count" | "resources";
    } = {},
  ): Promise<T> {
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(130000)])
      : AbortSignal.timeout(130000);
    // Server-supplied proxy paths must stay on this service origin.
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) throw new LocalError("INVALID_RESPONSE");
    const key = this.key();
    const response = await this.fetchImpl(path, {
      method: options.method ?? "GET",
      signal,
      credentials: "omit",
      headers: {
        Authorization: `Bearer ${key}`,
        ...(options.ifMatch === undefined ? {} : { "If-Match": JSON.stringify(options.ifMatch) }),
        ...(options.requireNew ? { "If-None-Match": "*" } : {}),
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }).catch((cause: unknown) => {
      if (signal.aborted) throw failure(signal.reason);
      if (cause instanceof Error && ["TimeoutError", "AbortError"].includes(cause.name)) throw failure(cause);
      throw new LocalError("NETWORK");
    });
    if (!response.ok) {
      const error = await readFailure(path, response);
      if (response.status === 401 && !error.native) this.unauthorized();
      throw error;
    }
    const id = requestId(response);
    options.onReceipt?.(id);
    if (response.status === 204 && !options.creation && !options.text) return undefined as T;
    let text: string;
    try {
      text = await response.text();
    } catch {
      if (signal.aborted) throw failure(signal.reason);
      throw new LocalError("NETWORK", id);
    }
    if (options.text) {
      if (!text.trim() || !response.headers.get("content-type")?.toLowerCase().startsWith("application/toml"))
        throw new LocalError("INVALID_RESPONSE", id);
      return text as T;
    }
    let result: unknown;
    try {
      result = text.trim() ? JSON.parse(text) : undefined;
    } catch {
      throw new LocalError(options.creation ? "CREATE_UNKNOWN" : "INVALID_RESPONSE", id);
    }
    if (
      options.creation &&
      (response.status === 202 ||
        !result ||
        typeof result !== "object" ||
        (options.creation === "resources"
          ? !("state" in result) || result.state !== "active"
          : !("id" in result) || typeof result.id !== "string" || !result.id))
    )
      throw new LocalError("CREATE_UNKNOWN", id);
    return result as T;
  }

  /** Retain the originating request ID only for the check that just completed. */
  async checkHealth(serverId: string) {
    let trace: string | undefined;
    const result = await this.request<{ healthStatus: string; lastErrorCode?: string }>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/health-check`,
      {
        method: "POST",
        onReceipt: (id) => {
          trace = id;
        },
      },
    );
    if (!result || typeof result.healthStatus !== "string") throw new LocalError("INVALID_RESPONSE", trace);
    return { ...result, trace };
  }

  /** Count management reserves first; the server clears failed creates and exposes leftovers via node reconciliation. */
  async createSandbox(poolId: string, mode: string, input: SandboxInput) {
    if (mode === "resources")
      return this.request(`/api/v2/pools/${encodeURIComponent(poolId)}/sandboxes`, {
        method: "POST",
        body: input,
        creation: "resources",
      });
    const binding = await this.request<{ proxy_url: string; allocation_etag: string }>(
      `/api/v1/pools/${encodeURIComponent(poolId)}/sandboxes/${encodeURIComponent(input.sandbox_id)}/allocate`,
      { method: "POST", requireNew: true },
    ).catch((error: unknown) => {
      if (error instanceof ClusterApiError && error.status >= 400 && error.status < 500)
        throw new ClusterApiError(error.message, error.status, true, error.code, error.params, error.requestId);
      throw error;
    });
    if (
      binding?.proxy_url !== `/api/v1/sandboxes/${encodeURIComponent(input.sandbox_id)}/proxy` ||
      typeof binding?.allocation_etag !== "string" ||
      !binding.allocation_etag
    )
      throw new LocalError("CREATE_UNKNOWN");
    return this.request(`${binding.proxy_url}/v1/sandboxes`, {
      method: "POST",
      requireNew: true,
      ifMatch: binding.allocation_etag,
      creation: "count",
      body: {
        ...input.sandbox,
        resourceLimits: {
          cpu: `${input.resources.cpu * 1000}m`,
          memory: `${input.resources.memoryMb}Mi`,
          disk: `${input.resources.diskGb}Gi`,
          gpu: String(input.resources.gpuCount),
        },
        env: input.resources.environment,
        volumes: input.resources.volumes?.map((v) => ({
          name: v.name,
          host: { path: v.source },
          mountPath: v.target,
          readOnly: v.readOnly ?? false,
        })),
      },
    });
  }

  /** Destroy remotely and confirm 404 before returning a count allocation's capacity. */
  async deleteSandbox(
    item: Pick<Allocation, "sandbox_id" | "provider_sandbox_id" | "allocation_mode" | "proxy_url" | "allocation_etag">,
  ) {
    if (item.allocation_mode === "resources")
      return this.request(`/api/v2/sandboxes/${encodeURIComponent(item.sandbox_id)}`, { method: "DELETE" });
    if (!item.provider_sandbox_id) throw new LocalError("PROVIDER_REQUIRED");
    const path = `${item.proxy_url}/v1/sandboxes/${encodeURIComponent(item.provider_sandbox_id)}`;
    try {
      await this.request(path, { method: "DELETE" });
    } catch (error) {
      if (!(error instanceof ClusterApiError) || !error.native || error.status !== 404) throw error;
    }
    try {
      await this.request(path);
    } catch (error) {
      if (error instanceof ClusterApiError && error.native && error.status === 404)
        return this.request(`/api/v1/sandboxes/${encodeURIComponent(item.sandbox_id)}/allocation`, {
          method: "DELETE",
          ifMatch: item.allocation_etag,
        });
      throw error;
    }
    throw new LocalError("DESTRUCTION_UNCONFIRMED");
  }
}
