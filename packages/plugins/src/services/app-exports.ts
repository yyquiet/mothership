import { SubmissionError } from "./submission-types";
import {
  buildingMs,
  checkRequest,
  exportLimits,
  normalizeExport,
  type AppExportContext,
  type AppExportRuntime,
  type ExportRequest,
} from "./export-input";
import { expired, handoff, missing } from "./export-access";
import { active, exportState, finish, job, objectPrefix, type ExportOptions } from "./export-state";
import { exportRuntime } from "./export-runtime";
import { storageError } from "./export-transfer";
import { exportMaintenance } from "./export-maintenance";
import { exportDownload } from "./export-download";

export type AppExportService = ReturnType<typeof appExportService>;
export type AppExportJob = ReturnType<typeof job>;

/** Browser and Host operations deliberately share neither a bearer nor a caller-supplied workspace identifier. */
export function appExportService(options: ExportOptions) {
  const state = exportState(options);
  const runtime = exportRuntime(state);
  const maintenance = exportMaintenance(state, runtime);
  async function create(ctx: AppExportContext, body: ExportRequest) {
    await state.transaction((repo) => state.browser(repo, ctx));
    const { instanceId, organizationId, userId, memberId, generation, workspaceId, workspaceKind } = ctx.identity;
    if (!instanceId || !ctx.issueProof) throw new SubmissionError(403, "permission-denied");
    const store = state.storage();
    checkRequest(body);
    // Each frozen preview is its own idempotency key. Only the first may build the shared artifact.
    const operationId = body.previewId.toLowerCase();
    const { input, contentHash } = normalizeExport(
      body.input,
      await state.descriptor(),
      body.confirmedEnterprise,
      state.limits,
    );
    const enterprise = await state.enterprise({ ...ctx.identity, instanceId }, input);
    // A HEAD is a network operation. Re-lock and compare the exact row before using its result.
    let checked: { id: string; present: boolean } | undefined;
    for (;;) {
      let pendingProof: string | undefined;
      const result = await state
        .transaction(async (repo) => {
          await repo.lockAccount(userId);
          await state.browser(repo, ctx);
          const { operation, running, cached } = await repo.find(ctx.identity, operationId, contentHash);
          if (operation && operation.contentHash !== contentHash)
            throw new SubmissionError(409, "idempotency-conflict");
          await enterprise(repo, true);
          const match = operation ?? cached ?? running;
          if (match) {
            if (match.expiresAt && match.expiresAt.getTime() <= Date.now()) throw expired();
            if (match.status === "ready" && checked?.id !== match.id) return { probe: match };
            if (match.status === "ready" && !checked?.present) {
              const failed = await repo.update(match, finish("artifact-unavailable", ctx.requestId));
              if (operation) return { job: job(failed) };
              if (running) return { retry: true };
            } else if (
              active(match) &&
              (match.deadline.getTime() <= Date.now() ||
                match.instanceId !== instanceId ||
                !(await state.proof(repo, match)))
            ) {
              const failed = await repo.update(match, finish("APP_EXPORT_INTERRUPTED"));
              if (operation) return { job: job(failed) };
            } else {
              if (match.contentHash !== contentHash) throw new SubmissionError(409, "operation-busy");
              if (!operation) {
                if (match.operationIds.length >= 1024) throw new SubmissionError(429, "rate-limited");
                await repo.update(match, { operationIds: [...match.operationIds, operationId] });
              }
              return { job: job(match) };
            }
          }
          const id = crypto.randomUUID(),
            attempt = crypto.randomUUID();
          const proofId = ctx.issueProof!(id);
          if (!proofId) throw new SubmissionError(503, "proof-unavailable");
          pendingProof = proofId;
          const row = await repo.create({
            id,
            organizationId,
            userId,
            memberId,
            generation,
            workspaceId,
            workspaceKind,
            instanceId,
            proofId,
            attempt,
            operationIds: [operationId],
            input,
            contentHash,
            status: "building",
            requestId: ctx.requestId,
            objectKey: objectPrefix(id, attempt) + "application.tar.gz",
            deadline: new Date(Date.now() + buildingMs),
          });
          return { job: job(row) };
        })
        .catch((error) => {
          if (pendingProof) ctx.releaseProof?.(pendingProof);
          throw error;
        });
      if (result.job) return { job: result.job };
      if (result.probe) {
        const { id, objectKey, size } = result.probe;
        try {
          checked = { id, present: (await store.head(objectKey))?.size === size };
        } catch (error) {
          throw storageError(error);
        }
      }
    }
  }
  /** Only the original signed Host can obtain a token. Repeated polls after a lost
   * response receive the same attempt until uploading starts. */
  async function claim(host: Pick<AppExportRuntime, "identity" | "requestId">, previewId: string) {
    return state.transaction(async (repo) => {
      const key = previewId.toLowerCase();
      const row = await repo.byPreview(host.identity, key);
      if (!row) return { state: "waiting" } as const;
      if (row.operationIds[0] !== key || row.status !== "building") return { state: "closed" } as const;
      if (row.deadline.getTime() <= Date.now() || !(await state.proof(repo, row))) {
        await repo.update(row, finish("APP_EXPORT_INTERRUPTED", host.requestId));
        return { state: "closed" } as const;
      }
      return { state: "claimed", id: row.id, handoff: handoff(row) } as const;
    });
  }
  async function list(ctx: AppExportContext, limit = 20, offset = 0) {
    return state.transaction(async (repo) => {
      await state.browser(repo, ctx);
      const { items, total } = await repo.list(ctx.identity, limit, offset);
      return { items: items.map(job), total, enabled: !!state.objectStore, limits: exportLimits };
    });
  }
  async function get(ctx: AppExportContext, id: string) {
    return state.transaction(async (repo) => {
      await state.browser(repo, ctx);
      const row = await repo.get(id, ctx.identity);
      if (!row) throw missing();
      if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) throw expired();
      return job(row);
    });
  }
  async function cancel(ctx: AppExportContext, id: string) {
    const row = await state.transaction(async (repo) => {
      await state.browser(repo, ctx);
      const row = await repo.get(id, ctx.identity, true);
      if (!row) throw missing();
      return active(row) ? repo.update(row, finish(undefined, ctx.requestId)) : row;
    });
    if (row.status === "cancelled") await maintenance.cleanup(row.id);
    return job(row);
  }
  // Reconciliation retries cleanup after a lost acknowledgment or a failed delete.
  async function complete(...args: Parameters<typeof runtime.complete>) {
    const result = await runtime.complete(...args);
    if (result.status === "ready" && result.size! > exportLimits.partBytes) await maintenance.cleanup(result.id);
    return result;
  }
  async function fail(...args: Parameters<typeof runtime.fail>) {
    const result = await runtime.fail(...args);
    if (result.status === "failed") await maintenance.cleanup(result.id);
    return result;
  }
  return {
    list,
    get,
    create,
    claim,
    cancel,
    download: exportDownload(state),
    uploads: runtime.uploads,
    uploadPart: runtime.uploadPart,
    complete,
    fail,
    reconcile: maintenance.reconcile,
  };
}
