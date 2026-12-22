import { normalizePluginSourceCode } from "../../source-code";
import { checkMaintainer, type ActivePluginAdmin } from "./maintainer";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import type {
  PluginUploadIntent,
  PluginUploadIntentReply,
  PluginUploadStatus,
  PluginWorkspaceIdentity,
} from "../../contracts";
import type { Artifact, SubmissionRepository } from "../repositories/submissions";
import { defaultArchiveLimits, inspectPluginArchive } from "./archive";
import { PluginInspectionError, type PluginCompatibility } from "./inspection-types";
import { checkNewVersion, type publicationStore } from "./publication-store";
import { observeStream } from "./upload-stream";
import { validName, validVersion } from "./package-index";
import {
  requireBrowser,
  SubmissionError,
  validateInspectionMetadata,
  validText,
  type PluginBrowserContext,
  type VerifyUploadProof,
} from "./submission-types";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

/** Reduces external input to the exact fields and canonical values confirmed by the author. */
function normalized(value: unknown, limits: import("./inspection-types").ArchiveLimits): PluginUploadIntent {
  if (!value || typeof value !== "object") throw new SubmissionError(422, "invalid-intent");
  const p = value as Record<string, unknown>;
  let sourceCode;
  try { sourceCode = normalizePluginSourceCode(p.sourceCode); }
  catch { throw new SubmissionError(422, "invalid-source-code"); }
  if (
    !(p.resourceId == null || (typeof p.resourceId === "string" && uuidPattern.test(p.resourceId))) ||
    !validName(p.packageName) ||
    !validVersion(p.packageVersion) ||
    typeof p.name !== "string" ||
    !p.name.trim() ||
    !validText(p.name.trim(), 120) ||
    typeof p.notes !== "string" ||
    !validText(p.notes, 2000) ||
    typeof p.sha256 !== "string" ||
    !/^[a-f\d]{64}$/i.test(p.sha256) ||
    typeof p.size !== "number" ||
    !Number.isSafeInteger(p.size) ||
    p.size < 1 ||
    p.size > limits.compressedBytes ||
    typeof p.idempotencyKey !== "string" ||
    !uuidPattern.test(p.idempotencyKey)
  )
    throw new SubmissionError(422, "invalid-intent");
  return {
    resourceId: p.resourceId?.toLowerCase() ?? null,
    packageName: p.packageName,
    packageVersion: p.packageVersion,
    name: p.name.trim(),
    notes: p.notes,
    sha256: p.sha256.toLowerCase(),
    size: p.size,
    idempotencyKey: p.idempotencyKey.toLowerCase(),
    sourceCode,
  };
}

function sameWorkspace(row: Artifact, identity: PluginWorkspaceIdentity) {
  return (
    row.uploaderId === identity.userId &&
    row.workspaceId === identity.workspaceId &&
    row.organizationId === identity.organizationId &&
    row.memberId === identity.memberId &&
    row.instanceId === identity.instanceId
  );
}

/** Accepts exactly one write per intent and independently inspects the bytes stored at its private key. */
export function uploadService(
  repo: SubmissionRepository,
  store: ObjectStore | null,
  compatibility: PluginCompatibility,
  verifyUploadProof: VerifyUploadProof,
  activeAdmin: ActivePluginAdmin,
  publicationSnapshot: ReturnType<typeof publicationStore>["publicationSnapshot"],
  limits: import("./inspection-types").ArchiveLimits = defaultArchiveLimits,
) {
  const requireStore = () => {
    if (!store) throw new SubmissionError(503, "storage-unavailable");
    return store;
  };
  const state = async (row: Artifact): Promise<PluginUploadStatus> => ({
    id: row.id,
    status: row.status === "uploading" && row.expiresAt <= new Date() ? "expired" : row.status,
    expiresAt: row.expiresAt.toISOString(),
    claimed: await repo.claimed(row.id),
    submissionId: row.status === "ready" ? ((await repo.forArtifact(row.id))?.id ?? null) : null,
  });
  async function owned(identity: PluginWorkspaceIdentity, id: string) {
    const row = await repo.artifact(id);
    if (!row || !sameWorkspace(row, identity)) throw new SubmissionError(404, "upload-not-found");
    return row;
  }
  async function verify(row: Artifact, connection?: PostgresJsDatabase) {
    if (row.expiresAt <= new Date()) throw new SubmissionError(410, "upload-expired");
    if (
      row.sourceKind !== "managed-dsh" || !row.workspaceId || !row.organizationId || !row.memberId || !row.instanceId ||
      !row.sourceProofId ||
      !(await verifyUploadProof(
        {
          uploadId: row.id,
          proofId: row.sourceProofId,
          userId: row.uploaderId,
          organizationId: row.organizationId,
          workspaceId: row.workspaceId,
          memberId: row.memberId,
          instanceId: row.instanceId,
        },
        connection,
      ))
    )
      throw new SubmissionError(403, "upload-proof-invalid");
    if (row.expiresAt <= new Date()) throw new SubmissionError(410, "upload-expired");
    if (row.targetResourceId) {
      const tx = connection ?? repo.connection;
      await checkMaintainer(
        await repo.maintainer(row.targetResourceId, row.expectedPackageName, tx),
        row.targetResourceId,
        row.expectedPackageName,
        row.uploaderId,
        () => activeAdmin(tx, row.uploaderId),
      );
    }
  }
  async function receive(
    row: Artifact,
    body: ReadableStream<Uint8Array> | null,
    storage: ObjectStore,
    signal: AbortSignal,
  ) {
    const id = row.id;
    await verify(row);
    if (row.status === "ready") return repo.forArtifact(id);
    if (row.status !== "uploading") throw new SubmissionError(409, "upload-closed");
    const claim = await repo.claim(row);
    if (claim === "closed") throw new SubmissionError(409, "upload-closed");
    if (claim === "acquired") {
      if (!body) {
        await repo.invalidate(id);
        throw new SubmissionError(422, "upload-incomplete");
      }
      const incoming = observeStream(body, signal, row);
      try {
        await storage.put(row.objectKey, incoming.body, {
          size: row.expectedSize,
          contentType: "application/gzip",
          signal,
        });
      } catch (error) {
        const failure = incoming.failure();
        if (failure || (error instanceof ObjectStoreError && error.code === "invalid")) {
          await repo.invalidate(id);
          throw failure ?? new SubmissionError(422, "upload-incomplete");
        }
        // A lost PUT acknowledgement cannot authorize a second PUT, even after a process restart.
        throw new SubmissionError(503, "upload-unconfirmed");
      } finally {
        incoming.close();
      }
    }
    let object;
    try {
      object = await storage.read(row.objectKey, signal);
    } catch (error) {
      if (error instanceof ObjectStoreError && error.code === "missing")
        throw new SubmissionError(409, "upload-in-progress");
      throw error;
    }
    const stored = observeStream(object.body, signal);
    try {
      const inspection = await inspectPluginArchive(stored.body, {
        compatibility,
        limits,
        signal,
        deadline: row.expiresAt.getTime(),
        dshVersion: compatibility.dshVersion,
      });
      const d = inspection.definition;
      validateInspectionMetadata(inspection);
      if (
        d.sha256 !== row.expectedSha256 ||
        d.size !== row.expectedSize ||
        d.packageName !== row.expectedPackageName ||
        d.packageVersion !== row.expectedPackageVersion
      )
        throw new SubmissionError(422, "archive-mismatch");
      await verify(row);
      const submission = await repo.freeze(
        row,
        inspection,
        async (owner, definition, tx) => {
          await checkMaintainer(owner, row.targetResourceId, row.expectedPackageName, row.uploaderId, () =>
            activeAdmin(tx, row.uploaderId),
          );
          if (!row.targetResourceId) return;
          // The package lock and pending-name insert may both have waited for a newer release.
          const current = await publicationSnapshot(row.targetResourceId, tx);
          if (!current || current.definition.packageName !== definition.packageName)
            throw new SubmissionError(409, "resource-unavailable");
          checkNewVersion(definition, [current]);
        },
        (connection) => verify(row, connection),
      );
      if (!submission) throw new SubmissionError(409, "submission-conflict");
      return submission;
    } catch (error) {
      if (stored.failure() || signal.aborted) throw new SubmissionError(503, "storage-unavailable");
      if (error instanceof PluginInspectionError || error instanceof SubmissionError) {
        await repo.invalidate(id);
        if (error instanceof PluginInspectionError) throw new SubmissionError(422, error.code, error.location, error.diagnostic);
      }
      throw error;
    } finally {
      stored.close();
    }
  }
  return {
    async target(ctx: PluginBrowserContext, packageName: string | null) {
      if (!validName(packageName)) throw new SubmissionError(422, "invalid-package");
      const owner = await repo.maintainer(null, packageName);
      const authorize = () => checkMaintainer(owner, owner?.resourceId ?? null, packageName, ctx.identity.userId, () =>
        activeAdmin(repo.connection, ctx.identity.userId),
      );
      await authorize();
      // All releases advance SemVer and withdrawal never rewinds the current version.
      const highest = owner ? (await publicationSnapshot(owner.resourceId))?.definition.packageVersion ?? null : null;
      await requireBrowser(ctx);
      await authorize();
      return { resourceId: owner?.resourceId ?? null, highest };
    },
    async intent(ctx: PluginBrowserContext, value: unknown): Promise<PluginUploadIntentReply> {
      requireStore();
      const p = normalized(value, limits);
      const { userId, organizationId, memberId, workspaceId, instanceId } = ctx.identity;
      const intentDigest = hash(JSON.stringify([userId, organizationId, memberId, workspaceId, instanceId, p]));
      async function repeat(row: Artifact) {
        if (row.intentDigest !== intentDigest) throw new SubmissionError(409, "idempotency-conflict");
        return { ...(await state(row)), token: null };
      }
      const old = await repo.existing(workspaceId, userId, p.idempotencyKey);
      if (old && old.intentDigest !== intentDigest) throw new SubmissionError(409, "idempotency-conflict");
      const authorizeTarget = async (tx: PostgresJsDatabase) =>
        checkMaintainer(
          await repo.maintainer(p.resourceId, p.packageName, tx),
          p.resourceId,
          p.packageName,
          userId,
          () => activeAdmin(tx, userId),
        );
      // A ready first publication now has a permanent name claim; its original receipt remains replayable.
      if (!old || p.resourceId) await authorizeTarget(repo.connection);
      if (old) return repeat(old);
      const id = crypto.randomUUID();
      const token = randomBytes(32).toString("base64url");
      const row = await repo.insertIntent(
        {
          id,
          objectKey: "plugins/artifacts/" + id + "/package.tgz",
          tokenDigest: hash(token),
          expiresAt: new Date(Date.now() + 600_000),
          uploaderId: userId,
          organizationId,
          memberId,
          workspaceId,
          instanceId,
          intentDigest,
          expectedSize: p.size,
          expectedSha256: p.sha256,
          idempotencyKey: p.idempotencyKey,
          expectedPackageName: p.packageName,
          expectedPackageVersion: p.packageVersion,
          targetResourceId: p.resourceId,
          submissionName: p.name,
          submissionNotes: p.notes,
          sourceCode: p.sourceCode,
        },
        async (tx) => {
          await requireBrowser(ctx, tx);
          await authorizeTarget(tx);
        },
        () => {
          const proof = ctx.issueProof(id);
          if (!proof) throw new SubmissionError(503, "proof-unavailable");
          return proof;
        },
        (proof) => ctx.releaseProof?.(proof),
      );
      if (row) return { ...(await state(row)), token };
      const winner = await repo.existing(workspaceId, userId, p.idempotencyKey);
      if (!winner) throw new SubmissionError(503, "intent-unavailable");
      return repeat(winner);
    },
    async status(identity: PluginWorkspaceIdentity, id: string) {
      return state(await owned(identity, id));
    },
    async abandon(ctx: PluginBrowserContext, id: string) {
      await owned(ctx.identity, id);
      const closed = await repo.abandon(id, (tx) => requireBrowser(ctx, tx));
      if (!closed) throw new SubmissionError(409, "upload-already-claimed");
      return state(closed);
    },
    async accept(id: string, token: string, request: Request) {
      const storage = requireStore();
      const row = await repo.artifact(id);
      if (!row?.tokenDigest || row.sourceKind !== "managed-dsh" || !timingSafeEqual(Buffer.from(hash(token), "hex"), Buffer.from(row.tokenDigest, "hex")))
        throw new SubmissionError(401, "upload-token-invalid");
      const deadline = new AbortController();
      const remaining = row.expiresAt.getTime() - Date.now();
      if (remaining <= 0) throw new SubmissionError(410, "upload-expired");
      const timer = setTimeout(() => deadline.abort(), remaining);
      const signal = AbortSignal.any([request.signal, deadline.signal]);
      try {
        return await receive(row, request.body, storage, signal);
      } catch (error) {
        if (deadline.signal.aborted || row.expiresAt <= new Date()) {
          await repo.invalidate(id);
          throw new SubmissionError(410, "upload-expired");
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
