import { expect, spyOn, test } from "bun:test";
import { createPluginsModule } from "@mothership/plugins";
import { systemPublicationTransaction } from "@mothership/publications";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { fixtureBundle } from "./plugin-upload-fixture";
import { eq } from "drizzle-orm";
import { createS3ObjectStore, ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { pluginArtifact, pluginOperation, pluginSubmission } from "@mothership/plugins/db";
import { catalogFixture, testUrl } from "./plugin-catalog-fixture";
import { withRustfs } from "./rustfs-fixture";

/** Bound deterministic barriers so a broken lock order also drains the owned test clients. */
async function bounded(gate: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error("Race did not reach its barrier")), 10_000);
  });
  try {
    await Promise.race([gate, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

test.skipIf(!testUrl || process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP !== "1")(
  "GC preserves withdrawn publication bytes and drafts and resumes exact-key deletion after failed or lost acknowledgements",
  async () => {
    await withRustfs(async (fixture) => {
      expect((await fixture.runInit()).code).toBe(0);
      const objects = createS3ObjectStore(await fixture.appConfig());
      let fault: "denied" | "ack" | undefined = "denied";
      const store: ObjectStore = {
        ...objects,
        async delete(key, signal) {
          if (fault === "denied") throw new ObjectStoreError("denied", "private backend detail");
          await objects.delete(key, signal);
          if (fault === "ack") throw Error("private backend detail");
        },
      };
      try {
        await using f = await catalogFixture(store);
        const key = (id: string) => "plugins/artifacts/" + id + "/package.tgz";
        const refs = async (id: string) =>
          (await f.db.select().from(pluginSubmission).where(eq(pluginSubmission.artifactId, id)))[0]!;
        const status = async (id: string) =>
          (await f.db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id)))[0]!.status;
        const operations = (id: string) =>
          f.db.select().from(pluginOperation).where(eq(pluginOperation.artifactId, id));
        const upload = async (id: string) =>
          store.put(key(id), f.bytes, { size: f.bytes.length, contentType: "application/gzip" });

        // The version can be restored even when all submission rows alone would allow collection.
        const seeded = await f.pending();
        const [candidate] = await f.db
          .select()
          .from(pluginSubmission)
          .where(eq(pluginSubmission.id, seeded.submissionId));
        await f.db
          .insert(pluginSubmission)
          .values({
            ...candidate!,
            id: crypto.randomUUID(),
            artifactId: f.artifactId,
            definition: f.definition,
            status: "rejected",
            updatedAt: ago(31),
          });
        await f.store.withdraw(f.actor, f.entry.id, f.v1.id, await f.revision());
        const current = await f.store.get(f.actor, f.entry.id);
        expect(current?.versions[0]?.withdrawnAt).toBeInstanceOf(Date);
        const terminated = async (state: "rejected" | "withdrawn") => {
          const submission = await f.pending();
          const [row] = await f.db
            .update(pluginSubmission)
            .set({ status: state, updatedAt: ago(31) })
            .where(eq(pluginSubmission.id, submission.submissionId))
            .returning();
          await upload(row!.artifactId);
          return row!;
        };
        const draft = await terminated("rejected");
        await f.store.saveDraft(f.actor, f.entry.id, {
          name: "Retained draft",
          revision: await f.revision(),
          definition: draft.definition,
        });
        const collect = await terminated("withdrawn");
        const id = collect.artifactId;
        await f.db
          .insert(pluginOperation)
          .values({
            kind: "plugin-upload",
            operationId: id,
            targetDigest: collect.definition.sha256,
            actorId: collect.authorId,
          });
        const adjacent = key(id) + ".keep";
        await store.put(adjacent, f.bytes, { size: f.bytes.length, contentType: "application/gzip" });

        using warning = spyOn(console, "warn").mockImplementation(() => {});
        await f.mod.reconcile();
        expect(await status(id)).toBe("deleting");
        expect(await store.head(key(id))).toMatchObject({ size: f.bytes.length });
        const [failed] = await operations(id);
        expect(failed!.operationId).not.toBe(id);
        expect(failed!.result).toEqual({ stage: "retry", errorCode: "denied" });
        fault = "ack";
        await f.mod.reconcile();
        expect(await status(id)).toBe("deleting");
        expect(await store.head(key(id))).toBeNull();
        expect((await operations(id))[0]!.result).toEqual({ stage: "retry", errorCode: "unavailable" });
        expect(warning.mock.calls).toEqual(["denied", "unavailable"].map(errorCode => [{
          operationId: failed!.operationId, artifactId: id, stage: "retry", errorCode,
        }]));
        fault = undefined;
        await f.mod.reconcile();
        await f.mod.reconcile();
        expect(await status(id)).toBe("deleted");
        expect(await operations(id)).toMatchObject([
          { operationId: failed!.operationId, generation: 3, result: { stage: "deleted" } },
        ]);
        expect(await refs(id)).toMatchObject({ status: "withdrawn" });
        for (const kept of [f.artifactId, draft.artifactId]) {
          expect(await status(kept)).toBe("ready");
          expect(await store.head(key(kept))).toMatchObject({ size: f.bytes.length });
        }
        expect(await store.head(adjacent)).toMatchObject({ size: f.bytes.length });
        expect((await f.store.restore(f.actor, f.entry.id, f.v1.id, await f.revision())).withdrawnAt).toBeNull();
      } finally {
        objects.close();
      }
    });
  },
  180_000,
);

test.skipIf(!testUrl || process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP !== "1")(
  "PG freeze vs GC in both orders; a replacement worker fences the expired deletion attempt",
  async () => {
    await withRustfs(async (fixture) => {
      expect((await fixture.runInit()).code).toBe(0);
      const objects = createS3ObjectStore(await fixture.appConfig());
      try {
        await using f = await catalogFixture();
        const { input, bytes } = await fixtureBundle();
        const freeze = Promise.withResolvers<void>(),
          releaseFreeze = Promise.withResolvers<void>();
        const reading = Promise.withResolvers<void>(),
          releaseRead = Promise.withResolvers<void>();
        const deleting = Promise.withResolvers<void>(),
          releaseDelete = Promise.withResolvers<void>();
        const replacementEntered = Promise.withResolvers<void>(),
          releaseReplacement = Promise.withResolvers<void>();
        let order: "freeze-first" | "gc-first" = "freeze-first";
        let uploadId = "",
          inspected = false,
          deleteAttempts = 0;

        const mod = createPluginsModule({
          db: f.db,
          identity: f.identity,
          compatibility: pluginCompatibility,
          resolveRuntime: async () => null,
          objectStore: {
            ...objects,
            async read(...args) {
              const read = await objects.read(...args);
              inspected = true;
              return read;
            },
            async delete(...args) {
              if (++deleteAttempts === 1) {
                deleting.resolve();
                await releaseDelete.promise;
                throw new ObjectStoreError("denied", "late result");
              }
              replacementEntered.resolve();
              await releaseReplacement.promise;
              return objects.delete(...args);
            },
          },
          async verifyUploadProof(_binding, tx) {
            if (order === "freeze-first" && inspected) {
              if (tx) {
                freeze.resolve();
                await releaseFreeze.promise;
              } else {
                // The request still has its original deadline, but GC will see an expired DB intent while freeze holds its lock.
                await f.db
                  .update(pluginArtifact)
                  .set({ createdAt: ago(2), expiresAt: new Date(Date.now() + 1000) })
                  .where(eq(pluginArtifact.id, uploadId));
              }
            }
            if (order === "gc-first" && inspected && !tx) {
              reading.resolve();
              await releaseRead.promise;
            }
            return true;
          },
        });
        const send = async () => {
          const reply = await mod.browser(
            new Request("http://workbench.local/_mothership/plugins/upload-intents", {
              method: "POST",
              headers: { origin: "http://workbench.local", "content-type": "application/json" },
              body: JSON.stringify({ ...input, idempotencyKey: crypto.randomUUID() }),
            }),
            { identity: f.workspace, verify: async () => true, issueProof: () => crypto.randomUUID() },
          );
          expect(reply.status).toBe(201);
          const { id, token } = await reply.json();
          uploadId = id;
          return mod.plugin.handle(
            new Request("http://localhost/api/runtime/plugins/uploads/" + id, {
              method: "PUT",
              headers: { authorization: "PluginUpload " + token, "content-type": "application/octet-stream" },
              body: Buffer.from(bytes),
            }),
          );
        };
        const key = () => "plugins/artifacts/" + uploadId + "/package.tgz";
        let attempt = send();
        let collecting: Promise<void> | undefined, replacement: Promise<void> | undefined;
        try {
          await bounded(freeze.promise);
          const [row] = await f.db.select().from(pluginArtifact).where(eq(pluginArtifact.id, uploadId));
          await Bun.sleep(Math.max(0, row!.expiresAt.getTime() - Date.now() + 10));
          await bounded(mod.reconcile());
          releaseFreeze.resolve();
          expect((await attempt).status).toBe(200);
          await mod.reconcile();
          expect(await objects.head(key())).toMatchObject({ size: bytes.length });
          const [saved] = await f.db.select().from(pluginSubmission).where(eq(pluginSubmission.artifactId, uploadId));
          expect(saved?.status).toBe("pending");
          await f.db.update(pluginSubmission).set({ status: "withdrawn" }).where(eq(pluginSubmission.id, saved!.id));

          order = "gc-first";
          inspected = false;
          attempt = send();
          await bounded(reading.promise);
          await f.db
            .update(pluginArtifact)
            .set({ createdAt: ago(2), expiresAt: ago(1) })
            .where(eq(pluginArtifact.id, uploadId));
          collecting = mod.reconcile();
          await bounded(deleting.promise);
          // Acquire the artifact and publication locks while S3 is waiting. Reopen just the timestamp to isolate the deleting guard.
          await bounded(
            systemPublicationTransaction(f.db, async (tx) => {
              const [locked] = await tx
                .select()
                .from(pluginArtifact)
                .where(eq(pluginArtifact.id, uploadId))
                .for("update", { noWait: true });
              expect(locked?.status).toBe("deleting");
              await tx
                .update(pluginArtifact)
                .set({ expiresAt: new Date(Date.now() + 600_000) })
                .where(eq(pluginArtifact.id, uploadId));
            }),
          );
          releaseRead.resolve();
          expect((await attempt).status).toBe(409);
          expect(
            await f.db.select().from(pluginSubmission).where(eq(pluginSubmission.artifactId, uploadId)),
          ).toHaveLength(0);
          await mod.reconcile();
          expect(await objects.head(key())).toMatchObject({ size: bytes.length });
          // Simulate the first process disappearing after the commit and before its DELETE acknowledgement.
          await f.db
            .update(pluginArtifact)
            .set({ updatedAt: ago(1) })
            .where(eq(pluginArtifact.id, uploadId));
          replacement = mod.reconcile();
          await bounded(replacementEntered.promise);
          releaseDelete.resolve();
          await collecting;
          const attemptRows = () => f.db.select().from(pluginOperation).where(eq(pluginOperation.artifactId, uploadId));
          expect(await attemptRows()).toMatchObject([{ generation: 2, result: { stage: "deleting" } }]);
          releaseReplacement.resolve();
          await replacement;
          expect(await objects.head(key())).toBeNull();
          const [done] = await f.db.select().from(pluginArtifact).where(eq(pluginArtifact.id, uploadId));
          expect(done!.status).toBe("deleted");
          const ops = await f.db.select().from(pluginOperation).where(eq(pluginOperation.artifactId, uploadId));
          expect(ops).toMatchObject([{ generation: 2, result: { stage: "deleted" } }]);
        } finally {
          releaseFreeze.resolve();
          releaseRead.resolve();
          releaseDelete.resolve();
          releaseReplacement.resolve();
          await Promise.allSettled([attempt, collecting, replacement]);
        }
      } finally {
        objects.close();
      }
    });
  },
  180_000,
);
