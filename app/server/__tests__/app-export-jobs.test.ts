import { afterAll, expect, test, setSystemTime } from "bun:test";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { type ObjectStore, ObjectStoreError } from "@mothership/oss";
import { createPluginsModule, type AppExportContext, type ExportInput } from "@mothership/plugins";
import { pluginTestState, seedCatalogArtifact } from "@mothership/plugins/testing";
import type { PluginDefinition } from "@mothership/plugins/contracts";
import { createSystemPublications } from "@mothership/publications";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";
import { fixtureBundle } from "./plugin-upload-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url ? openDatabase(url).client : null;
afterAll(async () => {
  await admin?.end();
});
const uuid = () => crypto.randomUUID();

test.skipIf(!url)(
  "export transactions serialize creation and quota, recheck proofs, stream privately and retry cleanup",
  async () => {
    await using isolated = await temporaryDatabase(url!, admin!);
    const { db } = isolated;
    const { identity, scope, actor } = await enterpriseFixture(db);
    const member = (await identity.activeMember(scope.organizationId, scope.memberId))!;
    const owner = {
      ...scope,
      userId: member.userId,
      generation: member.generation,
      workspaceKind: "cloud" as const,
      workspaceId: uuid(),
      instanceId: uuid(),
    };
    const ctx: AppExportContext = { identity: owner, verify: async () => true, issueProof: uuid, requestId: uuid() };
    const { bytes, input: bundle } = await fixtureBundle();
    const { size, sha256 } = bundle;
    const descriptor = {
      formatVersion: 1 as const,
      templateVersion: "1",
      buildVersion: "1",
      nodeVersion: "22.0.0",
      pnpmVersion: "10.0.0",
      dshVersion: pluginCompatibility.dshVersion,
      appearanceSha256: sha256,
      brandSha256: sha256,
      patchSha256: sha256,
      templateSha256: sha256,
    };
    const input: ExportInput = {
      ...descriptor,
      name: "My app",
      version: "1.0.0",
      description: "",
      plugins: [{ name: bundle.packageName, version: bundle.packageVersion, source: "local", sha256, size }],
    };
    const body = { previewId: uuid(), input, confirmedEnterprise: false };
    const objects = new Map<string, Buffer>();
    let puts = 0,
      failDelete = false,
      unavailable = false,
      proof = true;
    const objectStore: ObjectStore = {
      async put(key, stream, options) {
        if (unavailable) throw new ObjectStoreError("unavailable", "offline");
        puts++;
        objects.set(key, Buffer.from(await new Response(stream as ReadableStream).arrayBuffer()));
        return options;
      },
      async read(key) {
        if (unavailable) throw new ObjectStoreError("unavailable", "offline");
        const data = objects.get(key);
        if (!data) throw new ObjectStoreError("missing", "missing");
        return {
          body: new Response(Buffer.from(data)).body!,
          metadata: { size: data.length, contentType: "application/gzip" },
        };
      },
      async head(key) {
        if (unavailable) throw new ObjectStoreError("unavailable", "offline");
        return objects.has(key) ? { size: objects.get(key)!.length, contentType: "application/gzip" } : null;
      },
      async delete(key) {
        if (failDelete) throw new ObjectStoreError("unavailable", "offline");
        objects.delete(key);
      },
      async *list(prefix) {
        for (const key of objects.keys()) if (key.startsWith(prefix)) yield key;
      },
      close() {},
    };
    let pauseVerify: (() => Promise<void>) | undefined;
    const mod = createPluginsModule({
      db,
      identity,
      compatibility: pluginCompatibility,
      objectStore,
      resolveRuntime: async () => owner,
      lockReceiptWorkspace: async () => true,
      verifyUploadProof: async () => proof,
      appExports: {
        descriptor: async () => descriptor,
        verifyWorkspace: async () => true,
        async verifyArchive({ source, inspect }) {
          const buffer = Buffer.from(await new Response(source).arrayBuffer());
          await inspect(buffer, 0);
          await pauseVerify?.();
          return { bytes: buffer.length, artifactSha256: sha256 };
        },
      },
    });
    const jobs = mod.appExports!;
    const injected = { ...body, objectKey: "injected" };
    await expect(jobs.create(ctx, injected)).rejects.toMatchObject({ status: 422 });
    const runtime = { identity: owner, requestId: uuid() };
    const claim = async (previewId: string, identity = owner) => {
      const result = await jobs.claim({ ...runtime, identity }, previewId);
      if (result.state !== "claimed") throw Error("Expected pending work");
      return { identity, token: result.handoff, requestId: uuid(), id: result.id };
    };
    expect(await jobs.claim(runtime, body.previewId)).toEqual({ state: "waiting" });
    const competing = { ...body, previewId: uuid() };
    const results = await Promise.all([jobs.create(ctx, body), jobs.create(ctx, body), jobs.create(ctx, competing)]);
    const id = results[0].job.id;
    expect(results.every((item) => item.job.id === id && !("handoff" in item))).toBe(true);
    const previews = [body.previewId, competing.previewId];
    const states = await Promise.all(previews.map((key) => jobs.claim(runtime, key)));
    expect(states.map((x) => x.state).sort()).toEqual(["claimed", "closed"]);
    const firstPreview = previews[states.findIndex((x) => x.state === "claimed")];
    const host = await claim(firstPreview);
    expect(host.id).toBe(id);
    expect((await claim(firstPreview)).token).toBe(host.token);
    for (const field of ["instanceId", "workspaceId", "memberId", "organizationId", "userId"]) {
      expect(await jobs.claim({ ...runtime, identity: { ...owner, [field]: uuid() } }, firstPreview)).toEqual({
        state: "waiting",
      });
    }
    const changed = { ...body, input: { ...input, name: "Changed" } };
    await expect(jobs.create(ctx, changed)).rejects.toMatchObject({ code: "idempotency-conflict" });
    await expect(jobs.create(ctx, { ...changed, previewId: uuid() })).rejects.toMatchObject({
      code: "operation-busy",
    });
    await expect(jobs.uploads({ ...host, token: "fake" }, id, { size, sha256 })).rejects.toThrow();
    await expect(
      jobs.uploads({ ...host, identity: { ...owner, instanceId: uuid() } }, id, { size, sha256 }),
    ).rejects.toThrow();
    await expect(jobs.uploads(host, id, { size: 500 * 1024 ** 2 + 1, sha256 })).rejects.toMatchObject({
      code: "APP_EXPORT_SIZE_LIMIT",
    });
    expect((await jobs.uploads(host, id, { size, sha256 })).received).toEqual([]);
    await expect(jobs.complete(host, id)).rejects.toMatchObject({ code: "upload-incomplete" });
    const upload = () => jobs.uploadPart(host, id, 1, { size, sha256, body: new Response(bytes).body! });
    unavailable = true;
    await expect(upload()).rejects.toMatchObject({ code: "storage-unavailable" });
    unavailable = false;
    await upload();
    await upload();
    await expect(
      jobs.uploadPart(host, id, 1, { size, sha256: "0".repeat(64), body: new Response(bytes).body! }),
    ).rejects.toMatchObject({ code: "idempotency-conflict" });
    expect(puts).toBe(1);
    expect((await jobs.uploads(host, id, { size, sha256 })).received).toEqual([1]);
    unavailable = true;
    await expect(jobs.complete(host, id)).rejects.toMatchObject({ code: "storage-unavailable" });
    expect((await jobs.get(ctx, id)).status).toBe("verifying");
    unavailable = false;
    let resume!: () => void;
    let entered!: () => void;
    const enteredVerify = new Promise<void>((resolve) => {
      entered = resolve;
    });
    pauseVerify = () =>
      new Promise<void>((resolve) => {
        pauseVerify = undefined;
        resume = resolve;
        entered();
      });
    const first = jobs.complete(host, id);
    await enteredVerify;
    try {
      expect((await jobs.complete(host, id)).status).toBe("verifying");
      setSystemTime(new Date(Date.now() + 90_000));
      await jobs.reconcile();
      expect((await jobs.get(ctx, id)).status).toBe("ready");
    } finally {
      setSystemTime();
      resume();
    }
    const ready = await first;
    expect(ready).toMatchObject({ id, size, sha256, status: "ready" });
    expect(await jobs.complete(host, id)).toEqual(ready);
    const offline = { ...ctx, identity: { ...owner, instanceId: undefined } };
    expect(Buffer.from(await new Response((await jobs.download(offline, id)).body).arrayBuffer())).toEqual(
      Buffer.from(bytes),
    );
    expect((await jobs.create(ctx, { ...body, previewId: uuid() })).job).toEqual(ready);
    await expect(jobs.get({ ...ctx, identity: { ...owner, workspaceId: uuid() } }, id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(jobs.get({ ...ctx, identity: { ...owner, generation: uuid() } }, id)).rejects.toThrow();
    unavailable = true;
    await expect(jobs.create(ctx, { ...body, previewId: uuid() })).rejects.toMatchObject({
      code: "storage-unavailable",
    });
    unavailable = false;
    // Same-length tampering must not complete a successful response.
    const existingKey = [...objects.keys()][0];
    objects.set(existingKey, Buffer.alloc(size));
    const corrupt = await jobs.download(ctx, id);
    await expect(new Response(corrupt.body).arrayBuffer()).rejects.toThrow();
    await expect(jobs.download(ctx, id)).rejects.toMatchObject({ code: "artifact-unavailable" });
    objects.clear();
    const nextPreview = uuid();
    const next = await jobs.create(ctx, { ...body, previewId: nextPreview });
    expect(next.job.id).not.toBe(id);
    const nextHost = await claim(nextPreview);
    await jobs.uploads(nextHost, next.job.id, { size, sha256 });
    await jobs.uploadPart(nextHost, next.job.id, 1, { size, sha256, body: new Response(bytes).body! });
    failDelete = true;
    const cancelled = await jobs.cancel(ctx, next.job.id);
    expect(cancelled).toMatchObject({
      status: "cancelled",
      description: input.description,
      pluginNames: [bundle.packageName],
    });
    expect(await jobs.claim(runtime, nextPreview)).toEqual({ state: "closed" });
    await expect(jobs.complete(nextHost, next.job.id)).rejects.toThrow();
    await jobs.reconcile();
    expect(objects.size).toBe(1);
    failDelete = false;
    await jobs.reconcile();
    expect(objects.size).toBe(0);
    const store = createSystemPublications<PluginDefinition>({ db, identity, kind: "plugin" });
    const definition: PluginDefinition = {
      format: 1,
      packageName: bundle.packageName,
      packageVersion: bundle.packageVersion,
      description: "",
      dshRange: "*",
      files: [],
      bundledDependencies: [],
      dependencies: [],
      artifactId: uuid(),
      size,
      sha256,
    };
    await seedCatalogArtifact(db, owner, definition, size);
    const entry = await store.create(actor, { key: "test", name: "Test", definition });
    const version = await store.publishDraft(actor, entry.id, entry.revision);
    await pluginTestState(db).claimName(entry.id, definition.packageName, owner.userId);
    const grants = async (ids: string[]) =>
      store.setOrganizations(actor, entry.id, ids, (await store.get(actor, entry.id))!.revision);
    await grants([owner.organizationId]);
    const managed = { ...input.plugins[0], source: "enterprise" as const, resourceId: entry.id, versionId: version.id };
    const enterprise = {
      ...body,
      previewId: uuid(),
      confirmedEnterprise: true,
      input: { ...input, plugins: [managed] },
    };
    await expect(jobs.create(ctx, enterprise)).rejects.toMatchObject({ status: 403 });
    // An unreported installation must not allow relabeling known enterprise bytes as local.
    await expect(jobs.create(ctx, { ...body, previewId: uuid() })).rejects.toMatchObject({ status: 403 });
    const localBody = { ...body, input: { ...input, plugins: [{ ...input.plugins[0], sha256: "d".repeat(64) }] } };
    const result = await mod.plugin.handle(
      new Request("http://localhost/api/v1/runtime/plugins/receipts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          resourceId: entry.id,
          versionId: version.id,
          generation: 1,
          operationId: uuid(),
          userEnabled: false,
          policy: "allowed",
          observed: "disabled",
        }),
      }),
    );
    expect(result.status).toBe(200);
    await expect(jobs.create(ctx, { ...body, previewId: uuid() })).rejects.toMatchObject({ status: 403 });
    const local = await jobs.create(ctx, { ...localBody, previewId: uuid() });
    await jobs.cancel(ctx, local.job.id);
    try {
      setSystemTime(new Date(Date.now() + 181_000));
      await expect(jobs.create(ctx, enterprise)).rejects.toMatchObject({ status: 403 });
    } finally {
      setSystemTime();
    }
    const managedJob = await jobs.create(ctx, enterprise);
    const managedHost = await claim(enterprise.previewId);
    const managedId = managedJob.job.id;
    await jobs.uploads(managedHost, managedId, { size, sha256 });
    await jobs.uploadPart(managedHost, managedId, 1, { size, sha256, body: new Response(bytes).body! });
    const done = await jobs.complete(managedHost, managedId);
    expect(done.status).toBe("ready");
    await grants([]);
    await expect(jobs.download(offline, managedId)).rejects.toMatchObject({ status: 403 });
    await expect(jobs.create(ctx, enterprise)).rejects.toMatchObject({ status: 403 });
    const recent = await jobs.list(offline);
    expect(JSON.stringify(recent)).not.toContain(entry.id);
    expect(recent.items.some((item) => item.id === managedId)).toBe(true);
    await grants([owner.organizationId]);
    try {
      setSystemTime(new Date(Date.parse(done.expiresAt!) - 2000));
      const download = await jobs.download(offline, managedId);
      setSystemTime(new Date(Date.parse(done.expiresAt!) + 1));
      await expect(jobs.download(offline, managedId)).rejects.toMatchObject({ code: "APP_EXPORT_EXPIRED" });
      await jobs.reconcile();
      expect(objects.size).toBe(1);
      await download.body.cancel();
      await jobs.reconcile();
      expect(objects.size).toBe(0);
    } finally {
      setSystemTime();
    }
    const absentPreview = uuid();
    const absent = await jobs.create(ctx, { ...enterprise, previewId: absentPreview });
    const absentHost = await claim(absentPreview);
    await jobs.uploads(absentHost, absent.job.id, { size, sha256 });
    await jobs.uploadPart(absentHost, absent.job.id, 1, { size, sha256, body: new Response(bytes).body! });
    await jobs.complete(absentHost, absent.job.id);
    objects.clear();
    await expect(jobs.download(offline, absent.job.id)).rejects.toMatchObject({ code: "artifact-unavailable" });
    const latePreview = uuid();
    const late = await jobs.create(ctx, { ...enterprise, previewId: latePreview });
    const lateHost = await claim(latePreview);
    await jobs.uploads(lateHost, late.job.id, { size, sha256 });
    try {
      setSystemTime(new Date(Date.now() + 601_000));
      await expect(
        jobs.uploadPart(lateHost, late.job.id, 1, { size, sha256, body: new Response(bytes).body! }),
      ).rejects.toMatchObject({ code: "APP_EXPORT_EXPIRED" });
      await jobs.reconcile();
      expect((await jobs.get(ctx, late.job.id)).status).toBe("failed");
    } finally {
      setSystemTime();
    }
    const reservations = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const identity = { ...owner, workspaceId: uuid() };
        const previewId = uuid();
        await jobs.create({ ...ctx, identity }, { ...localBody, previewId });
        return claim(previewId, identity);
      }),
    );
    const attempts = await Promise.allSettled(
      reservations.map((r) => jobs.uploads(r, r.id, { size: 500 * 1024 ** 2, sha256 })),
    );
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect(attempts.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "APP_EXPORT_QUOTA_EXCEEDED", params: { maxBytes: 2 * 1024 ** 3 } },
    });
    const lastPreview = uuid();
    const last = await jobs.create(ctx, { ...enterprise, previewId: lastPreview });
    const lastHost = await claim(lastPreview);
    proof = false;
    expect(await jobs.claim(runtime, lastPreview)).toEqual({ state: "closed" });
    await expect(jobs.uploads(lastHost, last.job.id, { size, sha256 })).rejects.toThrow();
    await jobs.reconcile();
    expect(await jobs.get(ctx, last.job.id)).toMatchObject({
      status: "failed",
      pluginNames: [managed.name],
      description: input.description,
    });
    proof = true;
    const retryId = uuid();
    const retry = await jobs.create(ctx, { ...enterprise, previewId: retryId });
    expect(retry.job.id).not.toBe(last.job.id);
    expect((await claim(retryId)).token).not.toBe(lastHost.token);
    await jobs.cancel(ctx, retry.job.id);
  },
  30000,
);
