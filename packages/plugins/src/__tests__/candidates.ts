import { createHash } from "node:crypto";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginDefinition, PluginDependency, PluginWorkspaceIdentity } from "../../contracts";
import { pluginArtifact, pluginSubmission } from "../../db/schema";
const uuid = () => crypto.randomUUID();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
/** Start at the committed B2 boundary, with a frozen submission and independently recorded artifact digest. */
export async function seedReviewCandidate(
  db: PostgresJsDatabase,
  author: PluginWorkspaceIdentity,
  changes: {
    resourceId?: string;
    packageName?: string;
    version?: string;
    userId?: string;
    name?: string;
    notes?: string;
    submittedAt?: string;
  } = {},
) {
  const id = uuid(),
    artifactId = uuid(),
    sha256 = hash(artifactId);
  const packageName = changes.packageName ?? "@example/p." + id,
    packageVersion = changes.version ?? "1.0.0";
  const userId = changes.userId ?? author.userId,
    resourceId = changes.resourceId ?? null;
  const name = changes.name ?? "Frozen name",
    notes = changes.notes ?? "Frozen notes";
  const definition: PluginDefinition = {
    artifactId,
    packageName,
    packageVersion,
    sha256,
    size: 42,
    description: "Frozen",
    dshRange: "^1",
    format: 1,
    dependencies: [],
    files: [],
    bundledDependencies: [],
  };
  const { artifactId: _id, ...inspected } = definition;
  await db.insert(pluginArtifact).values({
    id: artifactId,
    objectKey: "plugins/artifacts/" + artifactId + "/package.tgz",
    uploaderId: userId,
    organizationId: author.organizationId,
    memberId: author.memberId,
    workspaceId: author.workspaceId,
    instanceId: author.instanceId,
    tokenDigest: hash(uuid()),
    idempotencyKey: uuid(),
    intentDigest: hash(uuid()),
    expectedSha256: sha256,
    sha256,
    status: "ready",
    expectedSize: definition.size,
    size: definition.size,
    expectedPackageName: packageName,
    expectedPackageVersion: packageVersion,
    submissionName: name,
    submissionNotes: notes,
    targetResourceId: resourceId,
    inspection: { name, definition: inspected, unpackedBytes: 42 },
    expiresAt: new Date(),
  });
  await db.insert(pluginSubmission).values({
    id,
    resourceId,
    artifactId,
    packageName,
    packageVersion,
    name,
    notes,
    definition,
    authorId: userId,
    organizationId: author.organizationId,
    workspaceId: author.workspaceId,
    ...(changes.submittedAt ? { createdAt: new Date(changes.submittedAt) } : {}),
  });
  return {
    id,
    name,
    notes,
    packageName,
    artifactId,
    definition,
    input: {
      submissionId: id,
      submissionRevision: 1,
      resourceRevision: null as number | null,
      artifactSha256: sha256,
      operationId: uuid(),
    },
  };
}

/** Seed a private immutable artifact and create pending snapshots for publication/catalog scenarios. */
export async function seedCatalogArtifact(
  db: PostgresJsDatabase,
  workspace: PluginWorkspaceIdentity,
  definition: PluginDefinition,
  unpackedSize: number,
) {
  const { artifactId, sha256 } = definition,
    objectKey = "plugins/artifacts/" + artifactId + "/package.tgz";
  const [artifact] = await db
    .insert(pluginArtifact)
    .values({
      id: artifactId,
      objectKey,
      uploaderId: workspace.userId,
      organizationId: workspace.organizationId,
      memberId: workspace.memberId,
      workspaceId: workspace.workspaceId,
      instanceId: workspace.instanceId,
      expectedSize: definition.size,
      size: definition.size,
      tokenDigest: hash(artifactId),
      intentDigest: sha256,
      expectedSha256: sha256,
      sha256,
      status: "ready",
      inspection: { name: "Fixture", definition, unpackedBytes: definition.size },
      expectedPackageName: definition.packageName,
      expectedPackageVersion: "1.0.0",
      submissionName: "Fixture",
      submissionNotes: "",
      idempotencyKey: crypto.randomUUID(),
      expiresAt: new Date(),
    })
    .returning();
  async function pending(dependencies: PluginDependency[] = []) {
    const artifactId = crypto.randomUUID(),
      id = crypto.randomUUID(),
      packageName = "@fixture/pending-" + id;
    const { artifactId: _oldId, ...frozen } = { ...definition, dependencies, packageName };
    await db.insert(pluginArtifact).values({
      ...artifact!,
      id: artifactId,
      objectKey: "plugins/artifacts/" + artifactId + "/package.tgz",
      expectedPackageName: packageName,
      tokenDigest: hash(id),
      idempotencyKey: crypto.randomUUID(),
      inspection: { name: "Pending", definition: frozen, unpackedBytes: unpackedSize },
    });
    await db.insert(pluginSubmission).values({
      id,
      artifactId,
      packageName,
      packageVersion: "1.0.0",
      name: "Pending",
      notes: "",
      authorId: workspace.userId,
      organizationId: workspace.organizationId,
      workspaceId: workspace.workspaceId,
      definition: { ...frozen, artifactId },
    });
    return {
      submissionId: id,
      submissionRevision: 1,
      resourceRevision: null,
      artifactSha256: sha256,
      operationId: crypto.randomUUID(),
    };
  }
  return { pending, objectKey };
}
