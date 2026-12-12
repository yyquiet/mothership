import { expect, spyOn, test } from "bun:test";
import { createPluginsModule } from "@mothership/plugins";
import { systemPublicationTransaction } from "@mothership/publications";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { fixtureBundle } from "./plugin-upload-fixture";
import { createS3ObjectStore, ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { pluginTestState } from "@mothership/plugins/testing";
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
        const refs = async (id: string) => (await pluginTestState(f.db).forArtifact(id))[0]!;
        const status = async (id: string) => (await pluginTestState(f.db).artifacts(id))[0]!.status;
        const operations = (id: string) => pluginTestState(f.db).operations(id);
        const upload = async (id: string) =>
          store.put(key(id), f.bytes, { size: f.bytes.length, contentType: "application/gzip" });

        // The version can be restored even when all submission rows alone would allow collection.
        const seeded = await f.pending();
        await pluginTestState(f.db).addHistoricalRejection(seeded.submissionId, f.definition, ago(31));
        await f.store.withdraw(f.actor, f.entry.id, f.v1.id, await f.revision());
        const current = await f.store.get(f.actor, f.entry.id);
        expect(current?.versions[0]?.withdrawnAt).toBeInstanceOf(Date);
        const terminated = async (state: "rejected" | "withdrawn") => {
          const submission = await f.pending();
          const [row] = await pluginTestState(f.db).setSubmission(submission.submissionId, state, ago(31));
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
        await pluginTestState(f.db).recordUploadClaim(id, collect.definition.sha256, collect.authorId);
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
                await pluginTestState(f.db).setArtifact(uploadId, {
                  createdAt: ago(2),
                  expiresAt: new Date(Date.now() + 1000),
                });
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
            new Request("http://workbench.local/api/v1/workbench/plugins/upload-intents", {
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
            new Request("http://localhost/api/v1/runtime/plugins/uploads/" + id, {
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
          const [row] = await pluginTestState(f.db).artifacts(uploadId);
          await Bun.sleep(Math.max(0, row!.expiresAt.getTime() - Date.now() + 10));
          await bounded(mod.reconcile());
          releaseFreeze.resolve();
          expect((await attempt).status).toBe(200);
          await mod.reconcile();
          expect(await objects.head(key())).toMatchObject({ size: bytes.length });
          const [saved] = await pluginTestState(f.db).forArtifact(uploadId);
          expect(saved?.status).toBe("pending");
          await pluginTestState(f.db).setSubmission(saved!.id, "withdrawn");

          order = "gc-first";
          inspected = false;
          attempt = send();
          await bounded(reading.promise);
          await pluginTestState(f.db).setArtifact(uploadId, { createdAt: ago(2), expiresAt: ago(1) });
          collecting = mod.reconcile();
          await bounded(deleting.promise);
          // Acquire the artifact and publication locks while S3 is waiting. Reopen just the timestamp to isolate the deleting guard.
          await bounded(
            systemPublicationTransaction(f.db, async (tx) => {
              const [locked] = await pluginTestState(tx).lockArtifact(uploadId, true);
              expect(locked?.status).toBe("deleting");
              await pluginTestState(tx).setArtifact(uploadId, { expiresAt: new Date(Date.now() + 600_000) });
            }),
          );
          releaseRead.resolve();
          expect((await attempt).status).toBe(409);
          expect(await pluginTestState(f.db).forArtifact(uploadId)).toHaveLength(0);
          await mod.reconcile();
          expect(await objects.head(key())).toMatchObject({ size: bytes.length });
          // Simulate the first process disappearing after the commit and before its DELETE acknowledgement.
          await pluginTestState(f.db).setArtifact(uploadId, { updatedAt: ago(1) });
          replacement = mod.reconcile();
          await bounded(replacementEntered.promise);
          releaseDelete.resolve();
          await collecting;
          const attemptRows = () => pluginTestState(f.db).operations(uploadId);
          expect(await attemptRows()).toMatchObject([{ generation: 2, result: { stage: "deleting" } }]);
          releaseReplacement.resolve();
          await replacement;
          expect(await objects.head(key())).toBeNull();
          const [done] = await pluginTestState(f.db).artifacts(uploadId);
          expect(done!.status).toBe("deleted");
          const ops = await pluginTestState(f.db).operations(uploadId);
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
