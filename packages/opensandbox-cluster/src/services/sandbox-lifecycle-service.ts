import type { Database } from "bun:sqlite";
import { and, asc, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { failureFields } from "../../error-contract";
import { OpenSandboxHttpClient } from "../clients/opensandbox-http-client";
import type { ClusterDatabase } from "../db/client";
import { type SandboxBinding, sandboxBinding } from "../db/schema";
import { createLogger } from "../logging/logger";
import type { ClusterConfig } from "../types";
import { COUNT_ATTEMPT_METADATA_KEY, type CountRecoveryService } from "./count-recovery-service";
import { uniqueNativeAttemptId } from "./native-attempt";
import { nativeCreateError } from "./native-create-error";
import { errorKind as safeErrorKind } from "./request-error";
import type { Resources } from "./resource-accounting";
import { isManaged, LifecycleError, reserve, terminalStates } from "./resource-allocation";
import { rewriteSandboxCreateBody } from "./sandbox-volume-rewriter";
import { SchedulerLock } from "./scheduler-lock";
import type { ServerService } from "./server-service";
import { ServerTargetResolver } from "./server-target-resolver";

const logger = createLogger("cluster.lifecycle");
/** A workspace-relative host mount supplied by the platform. */
export interface ManagedVolume {
  name: string;
  source: string;
  target: string;
  readOnly?: boolean;
}
/** Caller-owned resources are separate from native sandbox runtime options. */
export interface ManagedCreate {
  sandbox_id: string;
  server_id?: string;
  lease_seconds?: number;
  resources: Resources & { environment?: Record<string, string>; volumes?: ManagedVolume[] };
  sandbox: { image: unknown; entrypoint?: string[]; metadata?: Record<string, string> };
}
/** Canonical hash is stable across object key ordering and excludes resolved defaults. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
/** Owns durable reservations and native OpenSandbox lifecycle coordination. */
export class SandboxLifecycleService {
  private readonly inFlight = new Set<string>();
  private readonly operations = new Set<Promise<unknown>>();
  private readonly lock: SchedulerLock;
  private readonly client: OpenSandboxHttpClient;
  private readonly resolver: ServerTargetResolver;
  constructor(
    private readonly db: ClusterDatabase,
    sqlite: Database,
    private readonly config: ClusterConfig,
    private readonly servers: ServerService,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.lock = new SchedulerLock(sqlite);
    this.client = new OpenSandboxHttpClient(config.proxyConnectTimeoutMs, config.proxyResponseTimeoutMs, fetchImpl);
    this.resolver = new ServerTargetResolver(db, config);
  }
  /** Read managed allocation details, including retained terminal records. */
  find(id: string) {
    const row = this.row(id);
    return row ? this.dto(row) : undefined;
  }
  /** Reserve once; unknown POST results never cause an automatic second POST. */
  create(poolId: string, input: ManagedCreate) {
    return this.track(this.createOnce(poolId, input));
  }
  private track<T>(operation: Promise<T>) {
    this.operations.add(operation);
    void operation.then(
      () => this.operations.delete(operation),
      () => this.operations.delete(operation),
    );
    return operation;
  }
  /** Drain accepted lifecycle operations before closing the durable store. */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.operations]);
  }
  private async createOnce(poolId: string, input: ManagedCreate) {
    if (
      !input ||
      typeof input.sandbox_id !== "string" ||
      !input.sandbox_id ||
      !input.resources ||
      !input.sandbox?.image
    )
      throw new LifecycleError("INVALID_REQUEST", 400, "invalid sandbox request");
    const allowed = ["image", "entrypoint", "metadata"];
    if (Object.keys(input.sandbox).some((k) => !allowed.includes(k)))
      throw new LifecycleError("INVALID_REQUEST", 400, "unsupported sandbox option");
    const volumes = input.resources.volumes?.map((item) => {
      if (
        !item ||
        typeof item.name !== "string" ||
        typeof item.source !== "string" ||
        !item.source ||
        typeof item.target !== "string" ||
        !item.target.startsWith("/")
      )
        throw new LifecycleError("INVALID_REQUEST", 400, "invalid workspace volume", { reason: "INVALID_VOLUME" });
      return { name: item.name, host: { path: item.source }, mountPath: item.target, readOnly: item.readOnly ?? false };
    });
    // Validate traversal before reserving; the actual node root is applied by the existing HTTP client.
    rewriteSandboxCreateBody({ volumes }, "/validation-workspace");
    const hash = new Bun.CryptoHasher("sha256").update(canonical({ ...input, lease_seconds: undefined })).digest("hex");
    let fresh = false;
    const row = this.lock.run(() => {
      fresh = !this.row(input.sandbox_id);
      return reserve(
        this.db,
        this.config,
        poolId,
        input.sandbox_id,
        input.resources,
        hash,
        input.lease_seconds,
        input.server_id,
      );
    });
    this.assertLive(row);
    if (!fresh) return this.dto(row);
    this.inFlight.add(row.sandboxId);
    try {
      const body = {
        ...input.sandbox,
        resourceLimits: {
          cpu: `${input.resources.cpu * 1000}m`,
          memory: `${input.resources.memoryMb}Mi`,
          disk: `${input.resources.diskGb}Gi`,
          gpu: String(input.resources.gpuCount),
        },
        env: input.resources.environment,
        volumes,
        timeout: row.leaseSeconds,
        metadata: { ...input.sandbox.metadata, [COUNT_ATTEMPT_METADATA_KEY]: row.attemptId! },
      };
      const response = await this.remote(row, "POST", "/v1/sandboxes", body);
      if (!response.ok) {
        const failure = await nativeCreateError(response);
        if (!failure.definitive) throw new Error("native create result unknown");
        logger.error("native sandbox creation failed", {
          sandboxId: row.sandboxId,
          serverId: row.serverId,
          attemptId: row.attemptId,
          status: response.status,
          message: failure.message,
        });
        throw new LifecycleError("CREATE_FAILED", 502, failure.message, {
          reason: failure.reason,
          upstreamStatus: response.status,
        });
      } else {
        const result = (await response.json()) as { id?: string };
        if (typeof result.id !== "string" || !result.id) throw new Error("missing native sandbox id");
        this.patch(row, { providerSandboxId: result.id, state: "active", lastError: null });
      }
    } catch (error) {
      if (error instanceof LifecycleError && error.code === "CREATE_FAILED") {
        this.deleteAttempt(row);
        throw error;
      }
      this.patch(row, {
        state: "uncertain",
        nextRetryAt: Date.now() + 5000,
        lastError: "native create result unknown",
      });
    } finally {
      this.inFlight.delete(row.sandboxId);
    }
    if (row.expiresAt! <= Date.now() && !this.row(row.sandboxId)?.releaseReason)
      await this.release(row.sandboxId, "expiry");
    else if (this.row(row.sandboxId)?.releaseReason) await this.reconcile(row.sandboxId);
    const result = this.find(row.sandboxId);
    if (!result) throw new LifecycleError("ALLOCATION_RELEASED", 410, "allocation deleted");
    return result;
  }
  /** Power actions never reserve, recreate or extend an allocation. */
  power(id: string, action: "start" | "restart") {
    return this.track(this.changePower(id, action));
  }
  private poweredTarget(id: string) {
    const row = this.row(id);
    if (!row) throw new LifecycleError("NOT_FOUND", 404, "allocation not found", { reason: "ALLOCATION_MISSING" });
    this.assertLive(row);
    if (
      !isManaged(row) ||
      !row.attemptId ||
      !row.providerSandboxId ||
      row.state !== "active" ||
      row.releaseReason ||
      !row.expiresAt
    )
      throw new LifecycleError("ALLOCATION_INACTIVE", 409, "active managed allocation required");
    if (row.expiresAt <= Date.now()) throw new LifecycleError("LEASE_EXPIRED", 410, "lease expired");
    return { row, provider: row.providerSandboxId, attempt: row.attemptId };
  }
  private async changePower(id: string, action: "start" | "restart") {
    const { row, provider, attempt } = this.poweredTarget(id);
    // Draining only stops new allocations. Disabled nodes must never receive a power command.
    const status = this.servers.findById(row.serverId)?.status;
    if (status !== "active" && status !== "draining")
      throw new LifecycleError("SERVER_DISCONNECTED", 503, "node unavailable");
    if (this.inFlight.has(id)) throw new LifecycleError("ALLOCATION_CHANGED", 409, "operation in progress");
    this.inFlight.add(id);
    try {
      const result = await this.remote(
        row,
        "POST",
        `/v1/sandboxes/${encodeURIComponent(provider)}/${action}`,
        undefined,
        attempt,
      ).catch(() => {
        throw new LifecycleError("NODE_REQUEST_FAILED", 502, "node operation not confirmed");
      });
      if (!result.ok) {
        await result.body?.cancel();
        if (result.status === 409) throw new LifecycleError("ALLOCATION_CHANGED", 409, "sandbox state conflict");
        if (result.status === 410) throw new LifecycleError("LEASE_EXPIRED", 410, "lease expired");
        throw new LifecycleError("NODE_REQUEST_FAILED", 502, "node rejected operation", {
          upstreamStatus: result.status,
        });
      }
      const data = (await result.json().catch(() => null)) as Record<string, unknown> | null;
      if (data?.id !== provider || data.state !== "running" || typeof data.changed !== "boolean")
        throw new LifecycleError("INVALID_NODE_RESPONSE", 502, "invalid power response");
      const current = this.poweredTarget(id);
      if (
        current.attempt !== attempt ||
        current.provider !== provider ||
        current.row.serverId !== row.serverId ||
        current.row.poolId !== row.poolId
      )
        throw new LifecycleError("ALLOCATION_CHANGED", 409, "binding changed");
      return {
        sandbox_id: id,
        provider_sandbox_id: provider,
        state: "running" as const,
        changed: data.changed,
      };
    } finally {
      this.inFlight.delete(id);
    }
  }
  /** Persist release intent before contacting the node. */
  async release(id: string, reason = "manual") {
    const row = this.row(id);
    if (!row) throw new LifecycleError("NOT_FOUND", 404, "allocation not found", { reason: "ALLOCATION_MISSING" });
    if (!isManaged(row))
      throw new LifecycleError("INVALID_REQUEST", 400, "managed allocation required", { reason: "MANAGED_ONLY" });
    if (terminalStates.includes(row.state)) return this.dto(row);
    this.patch(row, { state: "releasing", releaseReason: reason, nextRetryAt: Date.now() });
    await this.reconcile(id);
    return this.find(id) ?? this.dto({ ...row, state: "released" });
  }
  /** Explicit deletion removes history only after the node's destruction is confirmed. */
  forgetReleased(id: string, proof: { pool_id: string; server_id: string; provider_id: string }) {
    this.lock.run(() => {
      const row = this.row(id);
      if (!row) return;
      if (
        !isManaged(row) ||
        row.state !== "released" ||
        row.poolId !== proof.pool_id ||
        row.serverId !== proof.server_id ||
        row.providerSandboxId !== proof.provider_id
      )
        throw new LifecycleError("IDEMPOTENCY_CONFLICT", 409, "released binding does not match receipt", {
          reason: "RECEIPT_MISMATCH",
        });
      this.db.delete(sandboxBinding).where(eq(sandboxBinding.sandboxId, id)).run();
    });
  }
  /** Destroy an active allocation or consume its terminal record. */
  async remove(id: string) {
    const original = this.row(id);
    if (!original) throw new LifecycleError("NOT_FOUND", 404, "allocation not found", { reason: "ALLOCATION_MISSING" });
    const result = await this.release(id, "delete");
    if (!terminalStates.includes(result.state)) return result;
    this.deleteAttempt(original);
    return;
  }
  /** Reconcile known IDs or metadata-correlated resources; absence cannot prove an unknown POST failed. */
  async reconcile(id: string) {
    let row = this.row(id);
    if (!row || terminalStates.includes(row.state)) return;
    if (row.expiresAt! <= Date.now()) {
      this.patch(row, { state: "releasing", releaseReason: row.releaseReason ?? "expiry" });
      row = this.row(id)!;
    }
    try {
      if (!row.providerSandboxId) {
        const query = new URLSearchParams({
          metadata: new URLSearchParams({ [COUNT_ATTEMPT_METADATA_KEY]: row.attemptId! }).toString(),
          page: "1",
          pageSize: "200",
        });
        const res = await this.remote(row, "GET", "/v1/sandboxes?" + query);
        if (!res.ok) throw new Error(`native sandbox lookup HTTP ${res.status}`);
        const providerId = uniqueNativeAttemptId(await res.json(), COUNT_ATTEMPT_METADATA_KEY, row.attemptId!);
        if (providerId) {
          this.patch(row, { providerSandboxId: providerId, state: "active" });
          row = this.row(id)!;
        } else {
          this.patch(row, { state: row.releaseReason ? "releasing" : "uncertain", nextRetryAt: Date.now() + 5000 });
          return;
        }
      }
      if (row.releaseReason) {
        if (this.inFlight.has(id)) {
          this.patch(row, { nextRetryAt: Date.now() + 5000 });
          return;
        }
        const res = await this.remote(row, "DELETE", `/v1/sandboxes/${encodeURIComponent(row.providerSandboxId!)}`);
        if (!res.ok && res.status !== 404) throw new Error(`native sandbox delete HTTP ${res.status}`);
        const check = await this.remote(row, "GET", `/v1/sandboxes/${encodeURIComponent(row.providerSandboxId!)}`);
        if (check.status !== 404) throw new Error(`native sandbox destruction unconfirmed (HTTP ${check.status})`);
        this.patch(row, {
          state: row.releaseReason === "expiry" ? "expired" : "released",
          nextRetryAt: null,
          lastError: null,
        });
        if (this.row(id)?.releaseReason === "delete") this.deleteAttempt(row);
      } else this.patch(row, { state: "active", retryCount: 0, nextRetryAt: null, lastError: null });
    } catch (error) {
      this.logFailure(row, "reconcile", error);
      const retries = row.retryCount + 1;
      this.patch(row, {
        retryCount: retries,
        nextRetryAt: Date.now() + Math.min(300000, 5000 * 2 ** Math.min(retries - 1, 6) * (0.8 + Math.random() * 0.4)),
        lastError: `${/^create HTTP \d{3}(?:;|$)/.test(row.lastError ?? "") ? `${row.lastError!.split(";")[0]}; ` : ""}native lifecycle reconciliation failed (${safeErrorKind(error)})`,
      });
      if (retries === 10)
        logger.error("cluster reconciliation repeatedly failed", {
          sandboxId: id,
          serverId: row.serverId,
          attemptId: row.attemptId,
          retries,
        });
    }
  }
  /** Process bounded oldest due work, including expiration ahead of retry backoff. */
  async reconcileDue() {
    const now = Date.now();
    const rows = this.db
      .select()
      .from(sandboxBinding)
      .where(
        and(
          isNotNull(sandboxBinding.requestHash),
          inArray(sandboxBinding.state, ["creating", "active", "uncertain", "releasing"]),
          or(
            and(inArray(sandboxBinding.state, ["creating", "active", "uncertain"]), lte(sandboxBinding.expiresAt, now)),
            and(
              inArray(sandboxBinding.state, ["creating", "uncertain", "releasing"]),
              sql`coalesce(${sandboxBinding.nextRetryAt}, 0) <= ${now}`,
            ),
          ),
        ),
      )
      .orderBy(sql`case when ${sandboxBinding.expiresAt} <= ${now} then 0 else 1 end`, asc(sandboxBinding.nextRetryAt))
      .limit(100)
      .all();
    let cursor = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, async () => {
        while (cursor < rows.length) {
          const row = rows[cursor++];
          if (row) await this.reconcile(row.sandboxId);
        }
      }),
    );
    const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, "resource reconciliation batch failed");
  }
  private row(id: string) {
    return this.db.select().from(sandboxBinding).where(eq(sandboxBinding.sandboxId, id)).get();
  }
  private deleteAttempt(original: SandboxBinding) {
    this.lock.run(() =>
      this.db
        .delete(sandboxBinding)
        .where(and(eq(sandboxBinding.sandboxId, original.sandboxId), eq(sandboxBinding.attemptId, original.attemptId!)))
        .run(),
    );
  }

  private logFailure(row: SandboxBinding, operation: string, error: unknown): void {
    logger.error("cluster native lifecycle failure", {
      sandboxId: row.sandboxId,
      serverId: row.serverId,
      attemptId: row.attemptId,
      state: row.state,
      retryCount: row.retryCount,
      operation,
      errorKind: safeErrorKind(error),
    });
  }
  private patch(original: SandboxBinding, change: Partial<SandboxBinding>) {
    this.lock.run(() => {
      const current = this.row(original.sandboxId);
      if (!current || current.attemptId !== original.attemptId || terminalStates.includes(current.state)) return;
      const reason =
        current.releaseReason === "delete" || change.releaseReason === "delete" ? "delete" : current.releaseReason;
      if (current.releaseReason && !terminalStates.includes(change.state ?? "")) {
        change = { ...change, state: "releasing", releaseReason: reason };
      }
      if (current.releaseReason) {
        change.releaseReason = reason;
        if (change.state === "failed") change.state = reason === "expiry" ? "expired" : "released";
      }
      this.db
        .update(sandboxBinding)
        .set({ ...change, updatedAt: Date.now() })
        .where(eq(sandboxBinding.sandboxId, current.sandboxId))
        .run();
    });
  }
  private async remote(row: SandboxBinding, method: string, path: string, body?: unknown, attempt?: string) {
    const server = this.servers.getCredentials(row.serverId)!;
    const target = this.resolver.resolve(row.serverId);
    return this.client.request(
      target.baseUrl,
      server.apiKey,
      new Request("http://cluster" + path, {
        method,
        redirect: "error",
        headers: { "content-type": "application/json", ...(attempt ? { "X-Cluster-Attempt": attempt } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      path,
      server.workspaceRoot,
      target.hostHeader,
    );
  }
  private assertLive(row: SandboxBinding) {
    if (row.state === "expired") throw new LifecycleError("LEASE_EXPIRED", 410, "lease expired");
    if (row.state === "released") throw new LifecycleError("ALLOCATION_RELEASED", 410, "allocation released");
    if (row.state === "failed") throw new LifecycleError("CREATE_FAILED", 409, "create failed");
  }
  private dto(row: SandboxBinding) {
    return {
      sandbox_id: row.sandboxId,
      pool_id: row.poolId,
      server_id: row.serverId,
      allocation_mode: row.allocationMode,
      ...failureFields(row.state, !!row.lastError),
      state: row.state,
      resources: { cpu: row.cpu, memoryMb: row.memoryMb, diskGb: row.diskGb, gpuCount: row.gpuCount },
      expires_at: row.expiresAt,
      provider_sandbox_id: row.providerSandboxId,
      proxy_url: `/api/v1/sandboxes/${encodeURIComponent(row.sandboxId)}/proxy`,
    };
  }
}
/** Runs bounded reconciliation and drains before its database is closed. */
export class ReconciliationWorker {
  private timer?: ReturnType<typeof setInterval>;
  private readonly pending = new Map<{ reconcileDue(): Promise<void> }, Promise<void>>();
  constructor(
    private readonly lifecycle: SandboxLifecycleService,
    private readonly countRecovery?: CountRecoveryService,
  ) {}
  start() {
    const tick = () => {
      for (const service of [this.lifecycle, this.countRecovery]) {
        if (!service || this.pending.has(service)) continue;
        const batch = service
          .reconcileDue()
          .catch(() => logger.error("sandbox reconciliation batch failed"))
          .finally(() => {
            this.pending.delete(service);
          });
        this.pending.set(service, batch);
      }
    };
    tick();
    this.timer = setInterval(tick, 5000);
  }
  async stop() {
    clearInterval(this.timer);
    await Promise.allSettled(this.pending.values());
    await this.lifecycle.drain();
    await this.countRecovery?.drain();
  }
}
