import type { ExportRepository, ExportRow } from "../repositories/app-exports";
import { SubmissionError } from "./submission-types";
import {
  exportLimits,
  normalizeExport,
  quotaBytes,
  retentionMs,
  sha256Pattern,
  type AppExportRuntime,
} from "./export-input";
import { expired, missing, runtimeMatches } from "./export-access";
import { active, finish, job, leased, partKey, release, type ExportState } from "./export-state";
import { assembleExport, integrity, putVerified, storageError, verifyStoredExport } from "./export-transfer";

const closed = () => new SubmissionError(409, "upload-closed");
const busy = () => new SubmissionError(409, "upload-in-progress");
const { maxBytes, partBytes } = exportLimits;
type Digest = { size: number; sha256: string };
function checkDigest({ size, sha256 }: Digest) {
  if (!Number.isSafeInteger(size) || size <= 0 || !sha256Pattern.test(sha256))
    throw new SubmissionError(422, "invalid-runtime-input");
  if (size > maxBytes) throw new SubmissionError(422, "APP_EXPORT_SIZE_LIMIT", undefined, undefined, { maxBytes });
}
const signalFor = (row: ExportRow) => AbortSignal.timeout(Math.max(1, row.deadline.getTime() - Date.now()));
const verificationLeaseMs = 60_000;
const verificationLease = (row: ExportRow) =>
  new Date(Math.min(row.deadline.getTime(), Date.now() + verificationLeaseMs));
const hostErrors = [
  "APP_EXPORT_SIZE_LIMIT",
  "APP_EXPORT_QUOTA_EXCEEDED",
  "APP_EXPORT_INTEGRITY_FAILED",
  "APP_EXPORT_SOURCE_CHANGED",
  "APP_EXPORT_INTERRUPTED",
  "archive-mismatch",
  "artifact-changed",
] as const;

/** No transaction spans an object transfer. Only the holder of the persisted lease may commit its result. */
export function exportRuntime(state: ExportState) {
  async function runtime(repo: ExportRepository, host: AppExportRuntime, id: string) {
    const row = await repo.get(id, undefined, true);
    if (!row) throw missing();
    runtimeMatches(row, host);
    if (row.deadline.getTime() <= Date.now()) throw expired();
    if (!(await state.proof(repo, row))) throw new SubmissionError(403, "upload-proof-invalid");
    return row;
  }

  async function recover(id: string, leaseId: string, error: SubmissionError, requestId: string) {
    await state.transaction(async (repo) => {
      const row = await repo.get(id, undefined, true);
      if (row?.leaseId !== leaseId) return;
      await repo.update(row, {
        ...release,
        ...(active(row) && error.status < 500 ? finish(error.code, requestId) : {}),
      });
    });
  }

  async function uploads(host: AppExportRuntime, id: string, body: Digest) {
    checkDigest(body);
    state.storage();
    return state.transaction(async (repo) => {
      await repo.lockAccount(host.identity.userId);
      const row = await runtime(repo, host, id);
      if (!active(row)) throw closed();
      if (row.status === "building") {
        if ((await repo.used(row.userId, new Date())) + body.size > quotaBytes)
          throw new SubmissionError(409, "APP_EXPORT_QUOTA_EXCEEDED", undefined, undefined, { maxBytes: quotaBytes });
        await repo.update(row, { status: "uploading", expectedSize: body.size, expectedSha256: body.sha256 });
      } else if (row.expectedSize !== body.size || row.expectedSha256 !== body.sha256)
        throw new SubmissionError(409, "idempotency-conflict");
      return { partBytes, received: row.parts.map((_, i) => i + 1) };
    });
  }

  async function uploadPart(
    host: AppExportRuntime,
    id: string,
    part: number,
    body: Digest & { body: ReadableStream<Uint8Array> },
  ) {
    checkDigest(body);
    const leaseId = crypto.randomUUID();
    const claim = await state.transaction(async (repo) => {
      const row = await runtime(repo, host, id);
      if (!["uploading", "verifying"].includes(row.status)) throw closed();
      const total = row.expectedSize!,
        single = total <= partBytes;
      if (
        !Number.isSafeInteger(part) ||
        part < 1 ||
        part > row.parts.length + 1 ||
        body.size !== Math.min(partBytes, total - (part - 1) * partBytes)
      )
        throw new SubmissionError(409, "upload-incomplete");
      const previous = row.parts[part - 1];
      if (previous) {
        if (previous.sha256 !== body.sha256) throw new SubmissionError(409, "idempotency-conflict");
        return null;
      }
      if (single && body.sha256 !== row.expectedSha256) throw integrity();
      if (leased(row)) throw busy();
      await repo.update(row, { leaseId, leaseUntil: row.deadline });
      return { row, file: { size: body.size, sha256: body.sha256, key: single ? row.objectKey : partKey(row, part) } };
    });
    if (!claim) {
      void body.body.cancel().catch(() => {});
      return { part };
    }
    try {
      await putVerified(state.storage(), body.body, claim.file, signalFor(claim.row));
      await state.transaction(async (repo) => {
        const row = await runtime(repo, host, id);
        if (row.leaseId !== leaseId || row.status !== "uploading") throw closed();
        await repo.update(row, { ...release, parts: [...row.parts, claim.file] });
      });
      return { part };
    } catch (error) {
      const failure = storageError(error);
      await recover(id, leaseId, failure, host.requestId);
      throw failure;
    }
  }

  // Large objects may need several leases. Never extend the immutable task deadline or
  // renew an expired lease, including after a long event-loop stall.
  function verificationHeartbeat(host: AppExportRuntime, row: ExportRow) {
    const controller = new AbortController();
    let pending = false;
    const timer = setInterval(async () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      try {
        await state.transaction(async (repo) => {
          const locked = await runtime(repo, host, row.id);
          if (locked.leaseId !== row.leaseId || locked.status !== "verifying" || !leased(locked)) throw busy();
          await repo.update(locked, { leaseUntil: verificationLease(locked) });
        });
      } catch (error) {
        controller.abort(error);
      } finally {
        pending = false;
      }
    }, verificationLeaseMs / 3);
    return {
      signal: AbortSignal.any([signalFor(row), controller.signal]),
      stop: () => clearInterval(timer),
      controller,
    };
  }

  async function complete(host: AppExportRuntime, id: string) {
    const leaseId = crypto.randomUUID();
    const row = await state.transaction(async (repo) => {
      const row = await runtime(repo, host, id);
      if (row.status === "ready") return row;
      if (!active(row)) throw closed();
      if (!row.expectedSize || row.parts.length !== Math.ceil(row.expectedSize / partBytes))
        throw new SubmissionError(409, "upload-incomplete");
      if (leased(row)) return row;
      return repo.update(row, {
        status: "verifying",
        leaseId,
        leaseUntil: verificationLease(row),
        requestId: host.requestId,
      });
    });
    if (row.leaseId !== leaseId) return job(row);
    const heartbeat = verificationHeartbeat(host, row);
    try {
      const file = { key: row.objectKey, size: row.expectedSize!, sha256: row.expectedSha256! };
      const { signal } = heartbeat;
      const store = state.storage();
      if (row.parts.length > 1) await assembleExport(store, row.parts, file, signal);
      await verifyStoredExport(store, file, row.input, state.verifyArchive, state.compatibility, state.limits, signal);
      const normalized = normalizeExport(row.input, await state.descriptor(), true, state.limits);
      if (normalized.contentHash !== row.contentHash) throw new SubmissionError(409, "APP_EXPORT_SOURCE_CHANGED");
      const enterprise = await state.enterprise(row, row.input);
      return await state.transaction(async (repo) => {
        const locked = await runtime(repo, host, id);
        // The successor owns both the status and any failure. A late verifier may only read it.
        if (locked.status === "ready" || (locked.status === "verifying" && locked.leaseId !== leaseId))
          return job(locked);
        if (locked.leaseId !== leaseId || locked.status !== "verifying") throw closed();
        if (!leased(locked)) throw new SubmissionError(503, "unavailable");
        await enterprise(repo, true);
        const now = Date.now();
        if (now >= row.deadline.getTime()) throw expired();
        return job(
          await repo.update(locked, {
            ...release,
            status: "ready",
            completedAt: new Date(now),
            expiresAt: new Date(now + retentionMs),
            size: file.size,
            sha256: file.sha256,
            cleaned: row.parts.length === 1,
          }),
        );
      });
    } catch (error) {
      const reason = heartbeat.controller.signal.reason;
      const failure = reason ? new SubmissionError(503, "unavailable") : storageError(error);
      await recover(id, leaseId, failure, host.requestId);
      throw failure;
    } finally {
      heartbeat.stop();
    }
  }

  async function fail(host: AppExportRuntime, id: string, code?: string) {
    const reason =
      hostErrors.find((item) => item.replaceAll("-", "_").toUpperCase() === code) ?? "APP_EXPORT_INTERRUPTED";
    return state.transaction(async (repo) => {
      const row = await runtime(repo, host, id);
      return job(active(row) ? await repo.update(row, finish(reason, host.requestId)) : row);
    });
  }
  return { uploads, uploadPart, complete, fail };
}
