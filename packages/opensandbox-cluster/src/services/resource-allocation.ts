import { eq } from "drizzle-orm";
import type { ClusterCode, ErrorParams } from "../../error-contract";
import type { ClusterDatabase } from "../db/client";
import { opensandboxServer, type SandboxBinding, sandboxBinding, sandboxPool } from "../db/schema";
import { BindingRepository } from "../repositories/binding-repository";
import type { ClusterConfig } from "../types";
import { dimensions, type Resources, resourceFits, sumResources, validateResources } from "./resource-accounting";
import { ServerTargetResolver } from "./server-target-resolver";
/** Domain errors carry the independent Cluster HTTP contract. */
export class LifecycleError extends Error {
  constructor(
    readonly code: ClusterCode,
    readonly status: number,
    message: string,
    readonly params?: ErrorParams,
  ) {
    super(message);
  }
}
export const terminalStates = ["released", "expired", "failed"];
/** Legacy v1 count allocations have no request fingerprint or managed lease. */
export function isManaged(row: SandboxBinding): boolean {
  return row.requestHash !== null;
}
/** Recover resource reservations without counting retained terminal history. */
export function allocated(db: ClusterDatabase, serverId: string): Resources {
  return sumResources(reservations(db, serverId));
}
/** Read each reservation independently so admission never rounds intermediate totals. */
export function reservations(db: ClusterDatabase, serverId: string): Resources[] {
  return db
    .select()
    .from(sandboxBinding)
    .where(eq(sandboxBinding.serverId, serverId))
    .all()
    .filter((b) => b.allocationMode === "resources" && !terminalStates.includes(b.state))
    .map((b) => ({ cpu: b.cpu!, memoryMb: b.memoryMb!, diskGb: b.diskGb!, gpuCount: b.gpuCount! }));
}
/** Return the configured budget in platform resource units. */
export function capacity(server: typeof opensandboxServer.$inferSelect): Resources {
  return {
    cpu: server.cpuCapacity!,
    memoryMb: server.memoryCapacityMb!,
    diskGb: server.diskCapacityGb!,
    gpuCount: server.gpuCapacity!,
  };
}
/** Atomically reserve on one eligible node; callers hold SchedulerLock. */
export function reserve(
  db: ClusterDatabase,
  config: ClusterConfig,
  poolId: string,
  id: string,
  resources: Resources,
  hash: string,
  lease?: number,
  serverId?: string,
): SandboxBinding {
  validateResources(resources);
  const existing = db.select().from(sandboxBinding).where(eq(sandboxBinding.sandboxId, id)).get();
  if (existing) {
    if (
      existing.poolId !== poolId ||
      existing.requestHash !== hash ||
      (lease !== undefined && lease !== existing.leaseSeconds)
    )
      throw new LifecycleError("IDEMPOTENCY_CONFLICT", 409, "sandbox parameters differ");
    return existing;
  }
  const pool = db.select().from(sandboxPool).where(eq(sandboxPool.id, poolId)).get();
  if (!pool) throw new LifecycleError("NOT_FOUND", 404, "pool not found", { reason: "POOL_MISSING" });
  if (pool.status !== "active")
    throw new LifecycleError("INVALID_REQUEST", 400, "active pool required", { reason: "POOL_INACTIVE" });
  const seconds = lease ?? pool.defaultLeaseSeconds;
  if (
    seconds === null ||
    !Number.isSafeInteger(seconds) ||
    seconds < 60 ||
    (pool.maxLeaseSeconds !== null && seconds > pool.maxLeaseSeconds) ||
    Date.now() + seconds * 1000 > 8640000000000000
  )
    throw new LifecycleError(
      "INVALID_REQUEST",
      400,
      "invalid lease_seconds",
      pool.maxLeaseSeconds !== null && seconds !== null && seconds > pool.maxLeaseSeconds
        ? { reason: "LEASE_LIMIT", limit: pool.maxLeaseSeconds }
        : { reason: "LEASE_INVALID" },
    );
  const resolver = new ServerTargetResolver(db, config);
  const nodes = db
    .select()
    .from(opensandboxServer)
    .where(eq(opensandboxServer.poolId, poolId))
    .all()
    .filter((s) => {
      if (s.status !== "active" || (serverId !== undefined && s.id !== serverId)) return false;
      try {
        resolver.resolve(s.id);
        return true;
      } catch {
        return false;
      }
    })
    .flatMap((server) => {
      if (pool.schedulingMode === "count") {
        const used = new BindingRepository(db).countByServer(server.id);
        const slots = server.maxSandboxes ?? 0;
        return used < slots ? [{ server, score: (used + 1) / slots }] : [];
      }
      const requests = [...reservations(db, server.id), resources];
      const total = sumResources(requests);
      const budget = capacity(server);
      return resourceFits(budget, requests)
        ? [
            {
              server,
              score: Math.max(...dimensions.filter((k) => budget[k] > 0).map((k) => total[k] / budget[k])),
            },
          ]
        : [];
    })
    .sort((a, b) => a.score - b.score || a.server.id.localeCompare(b.server.id));
  const server = nodes[0]?.server;
  if (!server)
    throw new LifecycleError("NO_CAPACITY", 409, "no node has sufficient resources", {
      reason: pool.schedulingMode === "count" ? "NO_SLOT" : "NO_RESOURCES",
    });
  const now = Date.now();
  return db
    .insert(sandboxBinding)
    .values({
      sandboxId: id,
      poolId,
      serverId: server.id,
      allocationMode: pool.schedulingMode,
      state: "creating",
      ...resources,
      attemptId: crypto.randomUUID(),
      requestHash: hash,
      leaseSeconds: seconds,
      expiresAt: now + seconds * 1000,
      createdAt: now,
      updatedAt: now,
      nextRetryAt: now + 5000,
    })
    .returning()
    .get();
}
