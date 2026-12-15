import { createHash } from "node:crypto";
import type { ObjectStore } from "@mothership/oss";
import {
  requirePublicationPermission, systemPublicationTransaction,
  type SystemPublicationContext, type SystemPublicationDependencies,
} from "@mothership/publications";
import type { PluginApprovalReply, PluginDefinition, PluginDirectPublishInput, PluginUploadPreview } from "../../contracts";
import { directUploadRepository } from "../repositories/direct-upload";
import { reviewRepository } from "../repositories/review";
import { lockPackageName, submissionRepository } from "../repositories/submissions";
import { defaultArchiveLimits, inspectPluginArchive } from "./archive";
import { checkDependencies, type PluginDependencies } from "./dependencies";
import { PluginInspectionError, type ArchiveLimits, type PluginCompatibility } from "./inspection-types";
import { checkNewVersion, preparePublicationDraft, publicationStore } from "./publication-store";
import { SubmissionError, validateInspectionMetadata, validText } from "./submission-types";
import { observeStream } from "./upload-stream";

type Actor = SystemPublicationContext<PluginDefinition>["actor"];
const actions = ["plugin.read", "plugin.upload", "plugin.write", "plugin.publish"];
const digest = (fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");

/** An unconfirmed object stays in the existing expiring upload pool until publication commits. */
export function directUploadService({ db, identity, objectStore, compatibility, limits = defaultArchiveLimits, sources }:
  SystemPublicationDependencies & {
    objectStore: ObjectStore | null;
    compatibility: PluginCompatibility;
    limits?: ArchiveLimits;
    sources?: PluginDependencies;
  }) {
  const repo = directUploadRepository(db);
  const submissions = submissionRepository(db);
  function authorize(actor: Actor) {
    for (const action of actions) requirePublicationPermission(actor, action);
  }

  async function preview(actor: Actor, file: File, requestSignal: AbortSignal): Promise<PluginUploadPreview> {
    authorize(actor);
    if (!objectStore) throw new SubmissionError(503, "storage-unavailable");
    if (!file.size || file.size > limits.compressedBytes) throw new SubmissionError(422, "archive-limit");
    const deadline = Date.now() + 120_000;
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(120_000)]);
    const inspection = await inspectPluginArchive(file.stream(), {
      compatibility, limits, signal, deadline, dshVersion: compatibility.dshVersion,
    }).catch(error => {
      if (error instanceof PluginInspectionError) throw new SubmissionError(422, error.code, error.location, error.diagnostic);
      throw error;
    });
    const id = crypto.randomUUID();
    const definition: PluginDefinition = { ...inspection.definition, artifactId: id, adminUpload: true };
    const { packageName, packageVersion, sha256, size } = definition;
    if (size !== file.size) throw new SubmissionError(422, "archive-mismatch");
    validateInspectionMetadata(inspection);
    await repo.checkPending(packageName);
    const owner = await submissions.maintainer(null, packageName);
    const entry = owner ? await publicationStore(db, identity, sources).get(actor, owner.resourceId) : null;
    const prior = entry?.versions.find(v => v.id === entry.currentVersionId);
    if (owner && (!entry || prior?.definition.packageName !== packageName))
      throw new SubmissionError(409, "resource-unavailable");
    checkNewVersion(definition, entry?.versions ?? []);
    const current = entry && prior ? {
      id: entry.id, revision: entry.revision, packageVersion: prior.definition.packageVersion,
      withdrawnAt: prior.withdrawnAt?.toISOString() ?? null,
      enabled: entry.enabled, organizationIds: entry.organizationIds, userIds: entry.userIds ?? [],
    } : null;
    const dependencyWarnings = await checkDependencies({
      actor, connection: db, organizationIds: entry ? entry.organizationIds : [], userIds: entry?.userIds ?? [],
    }, definition.dependencies, sources);
    const name = entry?.name ?? Array.from(inspection.name.trim()).slice(0, 120).join("");
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    const objectKey = "plugins/artifacts/" + id + "/package.tgz";
    // Reserve the key before the remote write so a crash or lost receipt cannot orphan private bytes.
    await repo.reserve({
      id, uploaderId: actor.userId, objectKey, idempotencyKey: id, expiresAt,
      targetResourceId: current?.id, targetRevision: current?.revision,
      expectedPackageName: packageName, expectedPackageVersion: packageVersion, expectedSha256: sha256, expectedSize: size,
      intentDigest: digest([actor.userId, id, sha256, current?.revision]), submissionName: name, submissionNotes: "",
    });
    try {
      await objectStore.put(objectKey, file.stream(), { size, contentType: "application/gzip", signal });
      const object = await objectStore.read(objectKey, signal);
      const stored = observeStream(object.body, signal, { expectedSize: size, expectedSha256: sha256 });
      try {
        if (object.metadata.size !== size) throw new SubmissionError(422, "archive-mismatch");
        await stored.body.pipeTo(new WritableStream());
      } finally {
        stored.close();
      }
    } catch (error) {
      await submissions.invalidate(id);
      if (error instanceof SubmissionError) throw error;
      throw new SubmissionError(503, "storage-unavailable");
    }
    await repo.inspected(id, inspection);
    return { id, name, definition, current, dependencyWarnings, expiresAt: expiresAt.toISOString() };
  }

  async function publish(actor: Actor, id: string, input: PluginDirectPublishInput): Promise<PluginApprovalReply> {
    authorize(actor);
    const { operationId, artifactSha256, resourceRevision, notes } = input;
    const name = input.name.trim();
    if (!name || !validText(name, 120) || !validText(notes, 2000)) throw new SubmissionError(422, "invalid-intent");
    const targetDigest = digest([id, artifactSha256, resourceRevision, name, notes]);
    const kind = "plugin-direct-publish";
    return systemPublicationTransaction(db, async tx => {
      for (const action of actions) {
        if (!await identity.activePlatformPermission(tx, actor.userId, action))
          throw new SubmissionError(403, "admin-required");
      }
      const operations = reviewRepository(tx);
      const previous = await operations.operation(operationId);
      if (previous) {
        if (previous.kind !== kind || previous.actorId !== actor.userId || previous.targetDigest !== targetDigest)
          throw new SubmissionError(409, "operation-conflict");
        return previous.result as PluginApprovalReply;
      }
      const uploads = directUploadRepository(tx);
      const row = await uploads.lock(id, actor.userId);
      if (row.status !== "uploading" || !row.inspection) throw new SubmissionError(409, "upload-closed");
      if (row.expiresAt <= new Date()) throw new SubmissionError(410, "upload-expired");
      const definition: PluginDefinition = { ...row.inspection.definition, artifactId: id, adminUpload: true };
      if (row.expectedSha256 !== artifactSha256 || definition.sha256 !== artifactSha256 ||
        row.expectedSize !== definition.size || row.expectedPackageName !== definition.packageName ||
        row.expectedPackageVersion !== definition.packageVersion)
        throw new SubmissionError(409, "artifact-changed");
      if (row.targetRevision !== resourceRevision) throw new SubmissionError(409, "resource-revision-changed");
      await lockPackageName(tx, definition.packageName);
      await uploads.checkPending(definition.packageName);
      const owner = await submissionRepository(tx).maintainer(null, definition.packageName);
      const resourceId = row.targetResourceId;
      if ((owner?.resourceId ?? null) !== resourceId) throw new SubmissionError(409, "resource-revision-changed");
      const store = publicationStore(tx, identity, sources);
      const entry = await preparePublicationDraft(store, actor, { id, name, definition, resourceId }, resourceRevision);
      if (!owner) await operations.claimName(entry.id, definition.packageName, actor.userId);
      const version = await store.publishDraft(actor, entry.id, entry.revision, notes);
      const result = { ...version, publishedAt: version.publishedAt.toISOString(), withdrawnAt: null };
      await uploads.complete(id, name, notes);
      await operations.record({ kind, operationId, actorId: actor.userId, artifactId: id, resourceId: entry.id,
        versionId: version.id, targetDigest, result });
      return result;
    });
  }
  return { authorize, preview, publish, maxBytes: limits.compressedBytes };
}
