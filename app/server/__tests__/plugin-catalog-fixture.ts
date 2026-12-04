import { createHash } from "node:crypto";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createPluginsModule } from "@mothership/plugins";
import type { PluginDefinition, PluginDependency, PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import { pluginArtifact, pluginSubmission, pluginMaintainer } from "@mothership/plugins/db";
import { createSystemPublications } from "@mothership/publications";
import type { ObjectStore } from "@mothership/oss";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";

export const digest = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex");
export const testUrl = process.env.MOTHERSHIP_TEST_DATABASE_URL;

/** Owns a migrated disposable database and one verified workspace for catalog boundary tests. */
export async function catalogFixture(objectStore: ObjectStore | null = null) {
  const url = testUrl!;
  const admin = openDatabase(url).client;
  const isolated = await temporaryDatabase(url, admin);
  const { db } = isolated;
  try {
    const fixture = await enterpriseFixture(db);
    const workspace = {
      ...fixture.scope,
      workspaceId: crypto.randomUUID(),
      instanceId: crypto.randomUUID(),
      userId: (await fixture.identity.directory.member(fixture.scope))!.userId,
    };
    let runtime: PluginWorkspaceIdentity | null | "denied" = workspace;
    let available = true;
    const source = (kind: PluginDependency["kind"]) =>
      createSystemPublications<{ fixture: true }>({ kind, db, identity: fixture.identity });
    const domains = {
      skill: source("skill"),
      mcp: source("mcp"),
      knowledge: source("knowledge"),
      agent: source("agent"),
    };
    let dependencyOffline = false;
    const reader = (store: typeof domains.skill) => ({
      publishedVersion: store.publishedVersion,
      visible: async (scope: typeof fixture.scope, id: string) => {
        if (dependencyOffline) throw Error("catalog offline");
        return store.visible(scope, id);
      },
    });
    const sources: NonNullable<Parameters<typeof createPluginsModule>[0]["sources"]> = {
      skill: reader(domains.skill),
      mcp: reader(domains.mcp),
      agent: {
        publishedVersion: domains.agent.publishedVersion,
        publishedForGrant: (id, context) => domains.agent.publishedVersion(id, context.connection),
        async visible(scope: typeof fixture.scope, id: string) {
          const row = await reader(domains.agent).visible(scope, id);
          return row && { ...row, policyReferences: [] };
        },
      },
      knowledge: reader(domains.knowledge),
    };
    const mod = createPluginsModule({
      db,
      objectStore,
      sources,
      compatibility: pluginCompatibility,
      identity: fixture.identity,
      verifyUploadProof: async () => false,
      resolveRuntime: async () => {
        if (!available) throw Error("offline");
        return runtime;
      },
    });
    const app = createApp(mod.plugin);
    const path = "/api/runtime/plugins";
    const runtimeRequest = (route: string, body?: unknown) => fixture.request(app, path + route, { body });
    const store = createSystemPublications<PluginDefinition>({ db, kind: "plugin", identity: fixture.identity });
    const artifactId = crypto.randomUUID(),
      content = "<script>alert(1)</script>";
    const archive = new Bun.Archive({ "package/untrusted.html": content }, { compress: "gzip" });
    const bytes = new Uint8Array(await (await archive.blob()).arrayBuffer()),
      sha256 = digest(bytes);
    const definition: PluginDefinition = {
      format: 1,
      packageName: "@org/pkg",
      packageVersion: "1.0.0",
      dshRange: "*",
      description: "fixture",
      files: [{ path: "untrusted.html", size: content.length, sha256: digest(content) }],
      bundledDependencies: [],
      dependencies: [],
      artifactId,
      size: bytes.length,
      sha256,
    };
    const objectKey = "plugins/artifacts/" + artifactId + "/package.tgz";
    const [artifact] = await db
      .insert(pluginArtifact)
      .values({
        id: artifactId,
        objectKey,
        uploaderId: workspace.userId,
        ...fixture.scope,
        workspaceId: workspace.workspaceId,
        instanceId: workspace.instanceId,
        expectedSize: bytes.length,
        size: bytes.length,
        tokenDigest: digest(artifactId),
        intentDigest: sha256,
        expectedSha256: sha256,
        sha256,
        status: "ready",
        inspection: { name: "Fixture", definition, unpackedBytes: bytes.length },
        expectedPackageName: definition.packageName,
        expectedPackageVersion: "1.0.0",
        submissionName: "Fixture",
        submissionNotes: "",
        idempotencyKey: crypto.randomUUID(),
        expiresAt: new Date(),
      })
      .returning();
    if (objectStore)
      await objectStore.put(objectKey, Buffer.from(bytes), { size: bytes.length, contentType: "application/gzip" });
    const entry = await store.create(fixture.actor, { key: "pkg", name: "Fixture", definition });
    const v1 = await store.publishDraft(fixture.actor, entry.id, entry.revision);
    await db
      .insert(pluginMaintainer)
      .values({ resourceId: entry.id, packageName: definition.packageName, userId: workspace.userId });
    const revision = async () => (await store.get(fixture.actor, entry.id))!.revision;
    const setGrants = async (ids: string[] | null) =>
      store.setOrganizations(fixture.actor, entry.id, ids, await revision());
    return {
      ...fixture,
      db,
      mod,
      app,
      domains,
      async pending(dependencies: PluginDependency[] = []) {
        const artifactId = crypto.randomUUID(),
          id = crypto.randomUUID(),
          packageName = "@fixture/pending-" + id;
        const { artifactId: _oldId, ...frozen } = { ...definition, dependencies, packageName };
        await db.insert(pluginArtifact).values({
          ...artifact!,
          id: artifactId,
          objectKey: "plugins/artifacts/" + artifactId + "/package.tgz",
          expectedPackageName: packageName,
          tokenDigest: digest(id),
          idempotencyKey: crypto.randomUUID(),
          inspection: { name: "Pending", definition: frozen, unpackedBytes: content.length },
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
      },
      content,
      dependencyOffline: () => {
        dependencyOffline = true;
      },
      runtimeRequest,
      workspace,
      entry,
      bytes,
      definition,
      artifactId,
      revision,
      store,
      v1,
      setGrants,
      runtime(value: typeof runtime) {
        runtime = value;
      },
      offline() {
        available = false;
      },
      async [Symbol.asyncDispose]() {
        await isolated[Symbol.asyncDispose]();
        await admin.end();
      },
    };
  } catch (error) {
    await isolated[Symbol.asyncDispose]();
    await admin.end();
    throw error;
  }
}
