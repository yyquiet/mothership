import {
  type ClusterCode,
  createRejectedHeader,
  type ErrorParams,
  problemBody,
  proxyErrorHeader,
} from "../../error-contract";
import { OpenSandboxHttpClient } from "../clients/opensandbox-http-client";
import type { ClusterDatabase } from "../db/client";
import type { SandboxBinding } from "../db/schema";
import { recordRequestError } from "../logging/http-logger";
import { createLogger } from "../logging/logger";
import type { ClusterConfig } from "../types";
import type { AllocationService } from "./allocation-service";
import { COUNT_ATTEMPT_METADATA_KEY, type CountRecoveryService } from "./count-recovery-service";
import { nativeCreateError } from "./native-create-error";
import { type NativeResources, nativeResources } from "./native-resources";
import { errorKind as safeErrorKind } from "./request-error";
import { isManaged, LifecycleError } from "./resource-allocation";
import { isSandboxCreateRequest, SandboxVolumeRewriteError } from "./sandbox-volume-rewriter";
import type { ServerService } from "./server-service";
import type { ServerTarget } from "./server-target-resolver";
import { ServerTargetError, ServerTargetResolver } from "./server-target-resolver";

const logger = createLogger("cluster.proxy");

export class ProxyError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: ClusterCode = "PROXY_ERROR",
    readonly params?: ErrorParams,
  ) {
    super(message);
  }

  response(rejected = false) {
    return Response.json(problemBody(this.code, this.message, this.params), {
      status: this.status,
      headers: { [proxyErrorHeader]: "true", ...(rejected && { [createRejectedHeader]: "true" }) },
    });
  }
}

/** Once the node request is in flight, a lost response cannot prove rejection. */
class NodeTransportError extends ProxyError {}

export class ProxyService {
  private readonly client: OpenSandboxHttpClient;

  constructor(
    private readonly servers: ServerService,
    private readonly allocations: AllocationService,
    connectTimeoutMs: number,
    responseTimeoutMs: number,
    fetchImpl: typeof fetch = fetch,
    db?: ClusterDatabase,
    config?: ClusterConfig,
    private readonly recoverTunnel?: (serverId: string) => Promise<boolean>,
    private readonly countRecovery?: CountRecoveryService,
  ) {
    this.client = new OpenSandboxHttpClient(connectTimeoutMs, responseTimeoutMs, fetchImpl);
    this.resolver = db && config ? new ServerTargetResolver(db, config) : undefined;
  }

  private readonly resolver?: ServerTargetResolver;

  /** Only conditional v1 creates own a count reservation and its recovery metadata. */
  async proxy(request: Request, path: string, serverId?: string, sandboxId?: string): Promise<Response> {
    const create = sandboxId && isSandboxCreateRequest(request.method, path);
    const conditional = create && request.headers.get("if-none-match") === "*";
    const original = create ? this.allocations.binding(sandboxId) : undefined;
    if (!conditional || !original || isManaged(original)) {
      const complete = original && !isManaged(original) ? this.countRecovery?.begin(original) : undefined;
      try {
        return await this.forward(request, path, serverId, sandboxId);
      } finally {
        complete?.();
      }
    }
    if (this.countRecovery?.hasInFlight(original.attemptId))
      throw new ProxyError(409, "allocation creation is already in progress", "ALLOCATION_CHANGED");
    try {
      const etag: unknown = JSON.parse(request.headers.get("if-match") ?? "null");
      if (typeof etag !== "string")
        throw new ProxyError(400, "If-Match is required for conditional create", "PROXY_ERROR", {
          reason: "INVALID_ETAG",
        });
      this.allocations.beginCountCreate(original.sandboxId, etag);
    } catch (error) {
      if (error instanceof LifecycleError) throw new ProxyError(error.status, error.message, error.code);
      if (error instanceof SyntaxError)
        throw new ProxyError(400, "invalid If-Match", "PROXY_ERROR", { reason: "INVALID_ETAG" });
      throw error;
    }
    const complete = this.countRecovery?.begin(original);
    try {
      const forwarded = await this.withCountAttempt(request, original.attemptId!);
      this.assertCountBinding(original);
      const response = await this.forward(forwarded, path, serverId, sandboxId);
      if (response.ok) {
        // Native creation has committed even if every local completion write is unavailable.
        try {
          if (!this.allocations.binding(original.sandboxId)?.providerSandboxId)
            this.allocations.finishCountCreate(original, false);
        } catch (error) {
          this.logObservationFailure(sandboxId, original.serverId, error);
        }
        return response;
      }
      // Preserve the original native body. Only the two documented Docker errors disambiguate a 500.
      const rejected =
        response.status === 500 && !response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")
          ? await nativeCreateError(response.clone()).then(
              (failure) => failure.definitive,
              () => false,
            )
          : response.status >= 400 && response.status < 500 && ![408, 499].includes(response.status);
      this.allocations.finishCountCreate(original, rejected);
      if (rejected) response.headers.set(createRejectedHeader, "true");
      return response;
    } catch (error) {
      recordRequestError(request, error);
      const rejected = error instanceof ProxyError && !(error instanceof NodeTransportError);
      this.allocations.finishCountCreate(original, rejected);
      if (error instanceof ProxyError) return error.response(rejected);
      throw error;
    } finally {
      complete?.();
    }
  }

  private async withCountAttempt(request: Request, attemptId: string): Promise<Request> {
    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      throw new ProxyError(400, "sandbox create body must be valid JSON", "PROXY_ERROR", { reason: "INVALID_BODY" });
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new ProxyError(400, "sandbox create body must be an object", "PROXY_ERROR", { reason: "INVALID_BODY" });
    const metadata = "metadata" in body ? body.metadata : undefined;
    if (metadata !== undefined && (!metadata || typeof metadata !== "object" || Array.isArray(metadata)))
      throw new ProxyError(400, "sandbox metadata must be an object", "PROXY_ERROR", { reason: "INVALID_BODY" });
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    return new Request(request, {
      headers,
      body: JSON.stringify({ ...body, metadata: { ...metadata, [COUNT_ATTEMPT_METADATA_KEY]: attemptId } }),
    });
  }

  private async forward(request: Request, path: string, serverId?: string, sandboxId?: string): Promise<Response> {
    this.assertCountCreateAvailable(request, path, sandboxId);
    let resolvedServerId = serverId;
    if (sandboxId) {
      const allocation = this.allocations.find(sandboxId);
      if (!allocation)
        throw new ProxyError(404, "sandbox allocation not found", "PROXY_ERROR", { reason: "ALLOCATION_MISSING" });
      resolvedServerId = allocation.server_id;
    }
    if (!resolvedServerId)
      throw new ProxyError(404, "proxy target not found", "PROXY_ERROR", { reason: "SERVER_MISSING" });
    const credentials = this.servers.getCredentials(resolvedServerId);
    const nodeAdministration = !!serverId && request.headers.get("x-cluster-native-admin") === "true";
    if (nodeAdministration && request.headers.get("if-match") !== this.servers.configurationEtag(resolvedServerId))
      throw new ProxyError(412, "node configuration changed", "PRECONDITION_FAILED");
    const managed = sandboxId ? this.allocations.binding(sandboxId) : undefined;
    if (managed && isManaged(managed)) {
      if (
        !/^\/?v1\/sandboxes\//.test(path) ||
        /[\\]|%2f|%5c/i.test(path) ||
        Array.from(path).some((character) => character.charCodeAt(0) < 32)
      )
        throw new ProxyError(403, "invalid managed proxy path", "PROXY_ERROR", { reason: "PROXY_FORBIDDEN" });
      if (managed.state === "released") throw new ProxyError(410, "allocation released", "ALLOCATION_RELEASED");
      if (managed.state === "failed") throw new ProxyError(409, "create failed", "CREATE_FAILED");
      if (managed.state === "expired" || (managed.expiresAt ?? Infinity) <= Date.now())
        throw new ProxyError(410, "lease expired", "LEASE_EXPIRED");
      if (managed.state !== "active")
        throw new ProxyError(409, "allocation is not active", "PROXY_ERROR", { reason: "ALLOCATION_INACTIVE" });
      const normalized = new URL(path, "http://cluster").pathname;
      const prefix = `/v1/sandboxes/${encodeURIComponent(managed.providerSandboxId ?? "")}`;
      if (!managed.providerSandboxId || !(normalized === prefix || normalized.startsWith(`${prefix}/`)))
        throw new ProxyError(403, "managed sandbox target mismatch", "PROXY_ERROR", { reason: "PROXY_FORBIDDEN" });
      const suffix = normalized.slice(prefix.length);
      const read = ["GET", "HEAD"].includes(request.method);
      if (
        !read &&
        !(suffix.startsWith("/proxy/") || (request.method === "POST" && ["/pause", "/resume"].includes(suffix)))
      )
        throw new ProxyError(403, "managed lifecycle mutation forbidden", "PROXY_ERROR", { reason: "PROXY_FORBIDDEN" });
    } else if (credentials?.schedulingMode === "resources" && !nodeAdministration) {
      throw new ProxyError(403, "resource nodes require a sandbox binding", "PROXY_ERROR", {
        reason: "PROXY_FORBIDDEN",
      });
    }
    if (!credentials)
      throw new ProxyError(404, "OpenSandbox Server not found", "PROXY_ERROR", { reason: "SERVER_MISSING" });
    if (credentials.status === "disabled") {
      throw new ProxyError(503, "OpenSandbox Server is unavailable", "PROXY_ERROR", { reason: "SERVER_DISCONNECTED" });
    }
    let target: ServerTarget;
    try {
      if (!this.resolver && !credentials.baseUrl)
        throw new ProxyError(503, "OpenSandbox Server has no direct address", "PROXY_ERROR", {
          reason: "SERVER_DISCONNECTED",
        });
      target = this.resolver?.resolve(resolvedServerId) ?? {
        baseUrl: credentials.baseUrl as string,
        transportMode: "direct" as const,
      };
    } catch (error) {
      if (error instanceof ServerTargetError && error.code === "SERVER_DISCONNECTED" && this.recoverTunnel) {
        const recovered = await this.recoverTunnel(resolvedServerId);
        if (recovered && this.resolver) {
          try {
            target = this.resolver.resolve(resolvedServerId);
          } catch (retryError) {
            if (retryError instanceof ServerTargetError)
              throw new ProxyError(503, retryError.message, "PROXY_ERROR", { reason: retryError.code });
            throw retryError;
          }
        } else {
          throw new ProxyError(503, error.message, "PROXY_ERROR", { reason: error.code });
        }
      } else if (error instanceof ServerTargetError) {
        throw new ProxyError(503, error.message, "PROXY_ERROR", { reason: error.code });
      } else {
        throw error;
      }
    }
    // Tunnel recovery can yield while a management create claims this binding.
    if (nodeAdministration && request.headers.get("if-match") !== this.servers.configurationEtag(resolvedServerId))
      throw new ProxyError(412, "node configuration changed", "PRECONDITION_FAILED");
    this.assertCountCreateAvailable(request, path, sandboxId);
    if (managed?.allocationMode === "count" && isSandboxCreateRequest(request.method, path))
      this.assertCountBinding(managed);
    const createSnapshot =
      managed?.allocationMode === "count" && isSandboxCreateRequest(request.method, path) ? request.clone() : undefined;
    try {
      const response = await this.client.request(
        target.baseUrl,
        credentials.apiKey,
        request,
        path,
        credentials.workspaceRoot,
        target.hostHeader,
      );
      if (managed?.allocationMode === "count" && response.ok && isSandboxCreateRequest(request.method, path)) {
        try {
          const result: unknown = await response.clone().json();
          if (
            result &&
            typeof result === "object" &&
            "id" in result &&
            typeof result.id === "string" &&
            result.id.trim()
          ) {
            let resources: NativeResources | undefined;
            try {
              resources = nativeResources(await createSnapshot?.json());
            } catch (error) {
              this.logObservationFailure(sandboxId, resolvedServerId, error);
            }
            try {
              this.allocations.rememberProviderId(managed, result.id, resources);
            } catch (error) {
              this.logObservationFailure(sandboxId, resolvedServerId, error);
              this.allocations.rememberProviderId(managed, result.id, resources);
            }
          }
        } catch (error) {
          // Observing an ID must not turn an already successful native create into a caller-visible failure.
          this.logObservationFailure(sandboxId, resolvedServerId, error);
        }
      }
      return response;
    } catch (error) {
      if (error instanceof SandboxVolumeRewriteError)
        throw new ProxyError(400, error.message, "PROXY_ERROR", { reason: "INVALID_VOLUME" });
      throw new NodeTransportError(
        error instanceof DOMException && error.name === "TimeoutError" ? 504 : 502,
        "OpenSandbox Server request failed",
        "PROXY_ERROR",
        error instanceof DOMException && error.name === "TimeoutError" ? { reason: "PROXY_TIMEOUT" } : undefined,
      );
    }
  }

  /** Manual unbinding can replace an allocation while body parsing or tunnel recovery is awaiting. */
  private assertCountBinding(original: SandboxBinding): void {
    const current = this.allocations.binding(original.sandboxId);
    if (
      current?.allocationMode !== "count" ||
      current.attemptId !== original.attemptId ||
      current.serverId !== original.serverId ||
      current.createdAt !== original.createdAt
    )
      throw new ProxyError(409, "allocation changed before sandbox creation", "ALLOCATION_CHANGED");
  }

  private assertCountCreateAvailable(request: Request, path: string, sandboxId?: string): void {
    if (!sandboxId || request.headers.get("if-none-match") === "*" || !isSandboxCreateRequest(request.method, path))
      return;
    const current = this.allocations.binding(sandboxId);
    if (current?.allocationMode === "count" && ["creating", "uncertain"].includes(current.state))
      throw new ProxyError(409, "allocation creation is already in progress or unresolved", "ALLOCATION_CHANGED");
  }

  private logObservationFailure(sandboxId: string | undefined, serverId: string, error: unknown): void {
    logger.error("count sandbox ID observation failed", {
      sandboxId,
      serverId,
      errorKind: safeErrorKind(error),
    });
  }
}
