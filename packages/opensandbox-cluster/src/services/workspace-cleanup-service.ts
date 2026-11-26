import { and, eq, lte } from "drizzle-orm";
import { OpenSandboxHttpClient } from "../clients/opensandbox-http-client";
import type { ClusterDatabase } from "../db/client";
import { workspaceCleanup } from "../db/schema";
import type { ClusterConfig } from "../types";
import { uniqueNativeAttemptId } from "./native-attempt";
import { LifecycleError } from "./resource-allocation";
import type { ServerService } from "./server-service";
import { ServerTargetResolver } from "./server-target-resolver";
import { workspaceCleanerProgram } from "./workspace-cleaner-program";

type Cleanup = typeof workspaceCleanup.$inferSelect;
const invalidProof = () => new LifecycleError("CLEANUP_UNCONFIRMED", 502, "workspace cleanup was not verified");
const attemptKey = "mothership.cleanup_attempt";
const retryMs = 5000;
const helperLease = 300;

/** Resumes one durable cleanup per (node, workspace); only a verified response from its mounted helper is proof. */
export class WorkspaceCleanupService {
  private readonly running = new Map<string, Promise<boolean>>();
  private readonly client: OpenSandboxHttpClient;
  private readonly resolver: ServerTargetResolver;
  constructor(
    private readonly db: ClusterDatabase,
    config: ClusterConfig,
    private readonly servers: ServerService,
    fetchImpl = fetch,
  ) {
    this.client = new OpenSandboxHttpClient(config.proxyConnectTimeoutMs, config.proxyResponseTimeoutMs, fetchImpl);
    this.resolver = new ServerTargetResolver(db, config);
  }

  /** Accept only canonical workspace names and trusted, credential-free maintenance image references. */
  async remove(serverId: string, workspaceId: string, image: string): Promise<boolean> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(workspaceId) ||
      !/^[\w][\w./:@-]{0,510}$/.test(image)
    )
      throw new LifecycleError("INVALID_REQUEST", 400, "invalid workspace or image");
    const server = this.servers.getCredentials(serverId);
    if (!server) throw new LifecycleError("NOT_FOUND", 404, "server not found");
    const identity = and(eq(workspaceCleanup.serverId, serverId), eq(workspaceCleanup.workspaceId, workspaceId));
    this.db
      .insert(workspaceCleanup)
      .values({
        serverId,
        workspaceId,
        image,
        workspaceRoot: server.workspaceRoot,
        attemptId: crypto.randomUUID(),
        phase: "new",
        nextRetryAt: Date.now(),
      })
      .onConflictDoNothing()
      .run();
    const job = this.db.select().from(workspaceCleanup).where(identity).get()!;
    if (job.workspaceRoot !== server.workspaceRoot)
      throw new LifecycleError(
        "WORKSPACE_ROOT_CHANGED",
        409,
        "restore the original node workspace root before cleanup",
      );
    if (job.phase === "done") return true;
    if (server.status === "disabled") throw new LifecycleError("SERVER_UNAVAILABLE", 503, "cleanup node unavailable");
    const key = JSON.stringify([serverId, workspaceId]);
    if (this.running.has(key)) return false;
    if (job.phase === "new" && image !== job.image) this.patch(job, { image });
    const operation = this.advance(job).catch((error: unknown) => {
      if (error instanceof LifecycleError) throw error;
      throw new LifecycleError("SERVER_UNAVAILABLE", 503, "cleanup node unavailable");
    });
    this.running.set(key, operation);
    try {
      return await operation;
    } finally {
      this.running.delete(key);
    }
  }

  /** Revisit pending work after restart; foreground retries may always advance it sooner. */
  async reconcileDue() {
    const jobs = this.db
      .select()
      .from(workspaceCleanup)
      .where(lte(workspaceCleanup.nextRetryAt, Date.now()))
      .orderBy(workspaceCleanup.nextRetryAt)
      .limit(16)
      .all();
    for (const job of jobs) {
      // A foreground caller may already have completed a later job in this batch.
      this.db
        .update(workspaceCleanup)
        .set({ nextRetryAt: Date.now() + retryMs })
        .where(and(eq(workspaceCleanup.attemptId, job.attemptId), lte(workspaceCleanup.nextRetryAt, Date.now())))
        .run();
      await this.remove(job.serverId, job.workspaceId, job.image).catch(() => {});
    }
  }

  /** Wait for foreground calls before closing SQLite. */
  async drain() {
    await Promise.allSettled(this.running.values());
  }

  private patch(job: Cleanup, change: Partial<Cleanup>) {
    this.db
      .update(workspaceCleanup)
      .set(change)
      .where(
        and(
          eq(workspaceCleanup.serverId, job.serverId),
          eq(workspaceCleanup.workspaceId, job.workspaceId),
          eq(workspaceCleanup.attemptId, job.attemptId),
        ),
      )
      .run();
    Object.assign(job, change);
  }

  private async advance(job: Cleanup): Promise<boolean> {
    const target = this.resolver.resolve(job.serverId);
    const server = this.servers.getCredentials(job.serverId)!;
    const remote = (method: string, path: string, body?: unknown) =>
      this.client.request(
        target.baseUrl,
        server.apiKey,
        new Request(`http://cluster${path}`, {
          method,
          redirect: "error",
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        path,
        job.workspaceRoot,
        target.hostHeader,
      );
    if (job.phase === "locating") {
      const query = new URLSearchParams({
        metadata: new URLSearchParams({ [attemptKey]: job.attemptId }).toString(),
        page: "1",
        pageSize: "2",
      });
      const res = await remote("GET", `/v1/sandboxes?${query}`);
      if (!res.ok) throw invalidProof();
      const list = (await res.json()) as {
        items?: { id: string; metadata?: Record<string, string> }[];
        pagination?: { hasNextPage: boolean; totalItems: number };
      };
      if (
        !Array.isArray(list?.items) ||
        list.pagination?.hasNextPage !== false ||
        list.pagination.totalItems !== list.items.length
      )
        throw invalidProof();
      if (!list.items.length) {
        // Unknown creates are inert: even if one appears late it receives no erase request and expires by native lease.
        this.patch(job, { phase: "new", attemptId: crypto.randomUUID() });
        return false;
      }
      const providerId = uniqueNativeAttemptId(list, attemptKey, job.attemptId);
      if (!providerId) throw invalidProof();
      this.patch(job, { phase: "ready", providerId });
    }
    if (job.phase === "new") {
      this.patch(job, { phase: "locating", nextRetryAt: Date.now() + retryMs });
      const result = await remote("POST", "/v1/sandboxes", {
        image: { uri: job.image },
        entrypoint: ["node", "-e", workspaceCleanerProgram, job.workspaceId, job.attemptId],
        timeout: helperLease,
        resourceLimits: { cpu: "250m", memory: "128Mi" },
        metadata: { [attemptKey]: job.attemptId },
        volumes: [
          {
            name: "workspace",
            host: { path: `mothership/${job.workspaceId}` },
            mountPath: "/mnt/workspace",
            readOnly: false,
          },
          { name: "workspace-root", host: { path: "." }, mountPath: "/mnt/workspace-root", readOnly: true },
        ],
      });
      if (!result.ok) throw invalidProof();
      const created = (await result.json()) as { id?: string };
      if (typeof created.id !== "string" || !created.id) throw invalidProof();
      this.patch(job, { phase: "ready", providerId: created.id });
    }
    const path = `/v1/sandboxes/${encodeURIComponent(job.providerId!)}`;
    if (job.phase === "ready") {
      const res = await remote("POST", `${path}/proxy/3080/verified-root/${job.attemptId}`);
      if (!res.ok) {
        const status = await remote("GET", path);
        if (status.status === 404) {
          this.patch(job, { phase: "new", attemptId: crypto.randomUUID(), providerId: null });
          throw invalidProof();
        }
        if (status.ok && [404, 502, 503, 504].includes(res.status)) return false;
        throw invalidProof();
      }
      const proof = (await res.json().catch(() => null)) as { attempt_id?: unknown; empty?: unknown } | null;
      if (proof?.attempt_id !== job.attemptId || proof.empty !== true) throw invalidProof();
      this.patch(job, { phase: "verified" });
    }
    const deleted = await remote("DELETE", path);
    if (!deleted.ok && deleted.status !== 404) throw invalidProof();
    const status = await remote("GET", path);
    if (status.status !== 404) {
      if (status.ok) return false;
      throw invalidProof();
    }
    this.patch(job, { phase: "done", nextRetryAt: null });
    return true;
  }
}
