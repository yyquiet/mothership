import { expect, test } from "bun:test";
import { fixtureBundle } from "./plugin-upload-fixture";
import { eq, sql } from "drizzle-orm";
import { createS3ObjectStore, ObjectStoreError, type ObjectStore } from "@mothership/oss";
import * as plugins from "@mothership/plugins";
import { pluginArtifact, pluginSubmission } from "@mothership/plugins/db";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { withRustfs } from "./rustfs-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const uuid = () => crypto.randomUUID();
const identity = {
  userId: "author",
  memberId: uuid(),
  workspaceId: uuid(),
  organizationId: uuid(),
  instanceId: uuid(),
};
const context = { identity, verify: async () => true, issueProof: () => uuid() };
test.skipIf(!url || process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP !== "1")(
  "real PG and RustFS freeze one authorized submission, recover committed bytes and reject changed bindings",
  async () => {
    expect(typeof plugins.createPluginsModule).toBe("function");
    const admin = openDatabase(url!).client;
    try {
      await using catalog = await temporaryDatabase(url!, admin);
      const db = catalog.db;
      const accounts = await enterpriseFixture(db);
      await withRustfs(async (fixture) => {
        expect((await fixture.runInit()).code).toBe(0);
        const store = createS3ObjectStore(await fixture.appConfig());
        let puts = 0,
          loseResponse = false,
          validProof = true;
        let pause: { entered: () => void; resume: Promise<void> } | undefined;
        let beforeRead: (() => Promise<void>) | undefined;
        let host: Bun.Server<undefined> | undefined;
        const faultStore: ObjectStore = {
          ...store,
          async read(...args) {
            await beforeRead?.();
            return store.read(...args);
          },
          async put(...args) {
            puts++;
            if (pause) {
              pause.entered();
              await pause.resume;
            }
            const result = await store.put(...args);
            if (loseResponse) throw new ObjectStoreError("unavailable", "unconfirmed");
            return result;
          },
        };
        try {
          let denyAtCommit = false;
          const mod = plugins.createPluginsModule({
            db,
            objectStore: faultStore,
            compatibility: pluginCompatibility,
            verifyUploadProof: async (binding, connection) => {
              if (!connection || !denyAtCommit) return validProof;
              const [staged] = await connection
                .select()
                .from(pluginSubmission)
                .where(eq(pluginSubmission.artifactId, binding.uploadId));
              expect(staged?.status).toBe("pending");
              return false;
            },
            resolveRuntime: async () => null,
            identity: accounts.identity,
          });
          host = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createApp(mod.plugin).fetch });
          const hostUrl = host.url;
          const browser = async (path: string, method: string, body?: unknown, ctx: Parameters<typeof mod.browser>[1] = context) =>
            mod.browser(
              new Request("http://workbench.local/_mothership/plugins/" + path, {
                method,
                headers: { origin: "http://workbench.local", "content-type": "application/json" },
                body: body === undefined ? undefined : JSON.stringify(body),
              }),
              ctx,
            );
          const { bytes, input } = await fixtureBundle();
          const intent = (changes = {}) =>
            browser("upload-intents", "POST", { ...input, userId: "forged", ...changes });
          const send = (id: string, token: string, data: Uint8Array = bytes) =>
            fetch(new URL("/api/runtime/plugins/uploads/" + id, hostUrl), {
              method: "PUT",
              headers: { authorization: "PluginUpload " + token, "content-type": "application/octet-stream" },
              body: Buffer.from(data),
            });
          const abandon = (id: string, ctx = context) => browser("upload-intents/" + id + "/abandon", "POST", {}, ctx);
          const released: string[] = [];
          const failed = await browser("upload-intents", "POST", { ...input, idempotencyKey: uuid() }, {
            ...context, verify: async (tx?: unknown) => !tx, issueProof: () => "unused-proof",
            releaseProof: (proof: string) => released.push(proof),
          });
          expect(failed.status).toBe(401);
          expect(released).toEqual(["unused-proof"]);
          // PostgreSQL rejected the insert before the later membership callback could run.
          await db.execute(sql`alter table plugin_artifacts add constraint lifecycle_test_intent check (submission_name <> 'blocked') not valid`);
          try {
            const response = await browser("upload-intents", "POST", { ...input, name: "blocked", idempotencyKey: uuid() }, {
              ...context, issueProof: () => "failed-insert", releaseProof: proof => released.push(proof),
            });
            expect(response.status).toBe(503);
            expect(released).toEqual(["unused-proof", "failed-insert"]);
          } finally {
            await db.execute(sql`alter table plugin_artifacts drop constraint lifecycle_test_intent`);
          }
          const lostKey = uuid();
          const lost = await (await intent({ idempotencyKey: lostKey })).json();
          expect(await (await intent({ idempotencyKey: lostKey })).json()).toMatchObject({ id: lost.id, token: null });
          expect(await (await browser("upload-intents/" + lost.id, "GET")).json()).toMatchObject({ claimed: false });
          expect((await abandon(lost.id, { ...context, identity: { ...identity, userId: "other" } })).status).toBe(404);
          expect(await (await abandon(lost.id)).json()).toMatchObject({ status: "invalid", claimed: false });
          expect((await abandon(lost.id)).status).toBe(200);
          expect((await send(lost.id, lost.token)).status).toBe(409);
          expect(puts).toBe(0);
          expect((await intent({ name: "invalid\u0000name", idempotencyKey: uuid() })).status).toBe(422);
          expect((await intent({ name: "🎵".repeat(120), idempotencyKey: uuid() })).status).toBe(201);
          const created = await intent();
          expect(created.status).toBe(201);
          const { id, token } = await created.json();
          expect(token).toHaveLength(43);
          const [row] = await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id));
          const artifactKey = `plugins/artifacts/${id}/package.tgz`;
          expect(row!.objectKey).toBe(artifactKey);
          expect(row!.tokenDigest).not.toBe(token);
          expect(row!.uploaderId).toBe(identity.userId);
          expect((await (await intent()).json()).id).toBe(id);
          for (const changes of [{ notes: "changed" }, { packageVersion: "2.0.0" }, { name: "changed" }, { size: 3 }])
            expect((await intent(changes)).status).toBe(409);
          expect((await send(id, "generic-runtime")).status).toBe(401);
          const generic = await mod.plugin.handle(
            new Request("http://localhost/api/runtime/plugins/uploads/" + id, {
              method: "PUT",
              headers: { authorization: "Bearer " + token },
              body: Buffer.from(bytes),
            }),
          );
          expect(generic.status).toBe(401);
          expect((await send(id, "b".repeat(43))).status).toBe(401);
          validProof = false;
          expect((await send(id, token)).status).toBe(403);
          expect(puts).toBe(0);
          validProof = true;
          loseResponse = true;
          expect((await send(id, token)).status).toBe(503);
          expect(await store.head(artifactKey)).toMatchObject({ size: bytes.length });
          expect(await db.select().from(pluginSubmission)).toHaveLength(0);
          loseResponse = false;
          const repeated = await Promise.all([send(id, token, new Uint8Array([1])), send(id, token)]);
          expect(repeated.map((x) => x.status)).toEqual([200, 200]);
          const frozen = await repeated[0]!.json();
          expect(frozen).toMatchObject({
            artifactId: id,
            authorId: "author",
            name: input.name,
            notes: input.notes,
            status: "pending",
            definition: { sha256: input.sha256, size: input.size, packageName: input.packageName },
          });
          expect(await (await send(id, token)).json()).toMatchObject({ id: frozen.id });
          expect(puts).toBe(1);
          expect((await abandon(id)).status).toBe(409);
          expect(await db.select().from(pluginSubmission)).toHaveLength(1);
          expect((await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id)))[0]!.status).toBe("ready");
          const other = { ...context, identity: { ...identity, userId: "other" } };
          expect(await (await browser("submissions", "GET", undefined, other)).json()).toEqual([]);
          const parallelInput = { ...input, idempotencyKey: uuid() };
          const pair = await Promise.all(
            [context, other].map(async (ctx) => {
              const result = await (await browser("upload-intents", "POST", parallelInput, ctx)).json();
              const [record] = await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, result.id));
              return record?.uploaderId;
            }),
          );
          expect(pair).toEqual([identity.userId, other.identity.userId]);
          expect((await browser("upload-intents/" + id, "GET", undefined, other)).status).toBe(404);
          expect(await (await browser("upload-intents/" + id, "GET")).json()).toMatchObject({
            submissionId: frozen.id,
            status: "ready",
          });
          expect((await browser("submissions/" + frozen.id + "/withdraw", "POST", { revision: 1 }, other)).status).toBe(
            404,
          );
          const adminList = (cookie: string) =>
            mod.plugin.handle(new Request("http://localhost/api/plugins/submissions", { headers: { cookie } }));
          expect((await adminList(await accounts.signInMember())).status).toBe(403);
          expect(await (await adminList(accounts.cookie)).json()).toHaveLength(1);
          let originalBinding = true;
          const slowRevision = new ReadableStream<Uint8Array>(
            {
              pull(c) {
                c.enqueue(new TextEncoder().encode('{"revision":1}'));
                originalBinding = false;
                c.close();
              },
            },
            { highWaterMark: 0 },
          );
          const stale = await mod.browser(
            new Request("http://workbench.local/_mothership/plugins/submissions/" + frozen.id + "/withdraw", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: slowRevision,
            }),
            { ...context, verify: async () => originalBinding },
          );
          expect(stale.status).toBe(401);
          expect((await db.select().from(pluginSubmission).where(eq(pluginSubmission.id, frozen.id)))[0]).toMatchObject(
            { status: "pending", revision: 1 },
          );
          const duplicate = await (await intent({ idempotencyKey: uuid() })).json();
          expect((await send(duplicate.id, duplicate.token)).status).toBe(409);
          expect((await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, duplicate.id)))[0]?.status).toBe(
            "invalid",
          );
          expect((await browser("submissions/" + frozen.id + "/withdraw", "POST", { revision: 2 })).status).toBe(409);
          expect(
            await (await browser("submissions/" + frozen.id + "/withdraw", "POST", { revision: 1 })).json(),
          ).toMatchObject({ revision: 2, status: "withdrawn" });
          // Both database waits must finish before the transaction asks the original proof to authorize commit.
          for (const lock of ["artifact", "pending-name"]) {
            const finalCheck = await (await intent({ idempotencyKey: uuid() })).json();
            const entered = Promise.withResolvers<void>(),
              resume = Promise.withResolvers<void>();
            beforeRead = async () => {
              entered.resolve();
              await resume.promise;
            };
            const attempt = send(finalCheck.id, finalCheck.token);
            try {
              await entered.promise;
              await db.transaction(async (blocker) => {
                if (lock === "artifact") {
                  await blocker
                    .select({ id: pluginArtifact.id })
                    .from(pluginArtifact)
                    .where(eq(pluginArtifact.id, finalCheck.id))
                    .for("update");
                } else {
                  await blocker
                    .update(pluginSubmission)
                    .set({ status: "pending" })
                    .where(eq(pluginSubmission.id, frozen.id));
                }
                resume.resolve();
                // Observe an actual blocking edge on this isolated database, without depending on scheduler timing.
                let waiting = false;
                const until = Date.now() + 5000;
                while (!waiting && Date.now() < until) {
                  const [edge] = await blocker.execute(sql`select exists(select 1 from pg_stat_activity a where
                    a.datname=current_database() and pg_backend_pid() = any(pg_blocking_pids(a.pid))) as waiting`);
                  waiting = edge?.waiting === true;
                  if (!waiting) await Bun.sleep(10);
                }
                expect(waiting).toBe(true);
                denyAtCommit = true;
                if (lock === "pending-name")
                  await blocker
                    .update(pluginSubmission)
                    .set({ status: "withdrawn" })
                    .where(eq(pluginSubmission.id, frozen.id));
              });
              expect((await attempt).status).toBe(403);
              expect(
                await db.select().from(pluginSubmission).where(eq(pluginSubmission.artifactId, finalCheck.id)),
              ).toHaveLength(0);
              expect(
                (await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, finalCheck.id)))[0]?.status,
              ).toBe("invalid");
            } finally {
              resume.resolve();
              await attempt;
              beforeRead = undefined;
              denyAtCommit = false;
            }
          }
          const bad = await (await intent({ idempotencyKey: uuid(), sha256: "0".repeat(64) })).json();
          expect((await send(bad.id, bad.token)).status).toBe(422);
          const [badArtifact] = await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, bad.id));
          expect(await store.head(badArtifact!.objectKey)).toBeNull();
          const short = await (await intent({ idempotencyKey: uuid() })).json();
          expect((await send(short.id, short.token, bytes.slice(0, -1))).status).toBe(422);
          expect(await db.select().from(pluginSubmission)).toHaveLength(1);
          const blocked = await (await intent({ idempotencyKey: uuid() })).json();
          const entered = Promise.withResolvers<void>(),
            resume = Promise.withResolvers<void>();
          pause = { entered: entered.resolve, resume: resume.promise };
          const first = send(blocked.id, blocked.token);
          await entered.promise;
          try {
            expect(await (await send(blocked.id, blocked.token)).json()).toMatchObject({ code: "upload-in-progress" });
            expect((await abandon(blocked.id)).status).toBe(409);
            expect(await (await browser("upload-intents/" + blocked.id, "GET")).json()).toMatchObject({
              claimed: true,
              status: "uploading",
            });
            validProof = false;
          } finally {
            resume.resolve();
          }
          expect((await first).status).toBe(403);
          validProof = true;
          pause = undefined;
          expect((await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, blocked.id)))[0]?.status).toBe(
            "invalid",
          );
          const race = await (await intent({ idempotencyKey: uuid(), sha256: "0".repeat(64) })).json();
          const beforeRace = puts;
          const [abandoned, upload] = await Promise.all([abandon(race.id), send(race.id, race.token)]);
          if (abandoned.ok) {
            expect(upload.status).toBe(409);
            expect(puts).toBe(beforeRace);
          } else {
            expect(abandoned.status).toBe(409);
            expect(upload.status).toBe(422);
            expect(puts).toBe(beforeRace + 1);
          }
          const stalled = await (await intent({ idempotencyKey: uuid() })).json();
          await db
            .update(pluginArtifact)
            .set({ expiresAt: new Date(Date.now() + 350) })
            .where(eq(pluginArtifact.id, stalled.id));
          let canceled = false;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 8));
            },
            cancel() {
              canceled = true;
            },
          });
          const fallback = AbortSignal.timeout(2500);
          const stopped = await mod.plugin.handle(
            new Request("http://localhost/api/runtime/plugins/uploads/" + stalled.id, {
              method: "PUT",
              headers: { authorization: "PluginUpload " + stalled.token },
              body: stream,
              signal: fallback,
            }),
          );
          expect(stopped.status).toBe(410);
          expect(canceled).toBe(true);
          expect(fallback.aborted).toBe(false);
          const malformed = await fixtureBundle("invalid\0description");
          const metadata = await (await intent(malformed.input)).json();
          expect((await send(metadata.id, metadata.token, malformed.bytes)).status).toBe(422);
          // Drive the B2/B3 handoff through both HTTP endpoints with the bytes inspected in RustFS.
          const fresh = await (await intent({ idempotencyKey: uuid() })).json();
          const submitted = await (await send(fresh.id, fresh.token)).json();
          const decision = await accounts.request(mod.plugin, "/api/plugins/submissions/" + submitted.id + "/approve", {
            cookie: accounts.cookie, body: { submissionId: submitted.id, submissionRevision: submitted.revision,
              resourceRevision: null, artifactSha256: input.sha256, operationId: uuid() },
          });
          expect(decision.status).toBe(200);
          const version = await decision.json();
          expect(version.definition).toEqual(submitted.definition);
          const resourceId = version.resourceId;
          expect((await browser("upload-intents", "POST", { ...input, idempotencyKey: uuid(), resourceId }, other)).status).toBe(403);
          expect((await intent({ idempotencyKey: uuid() })).status).toBe(409);
          const next = await (await intent({ idempotencyKey: uuid(), resourceId })).json();
          // Simulate a statement failure between insertion of the pending version and marking the bytes ready.
          await db.execute(sql`create function fail_ready() returns trigger language plpgsql as $function$
            begin if new.status='ready' then raise exception 'fixture fault'; end if; return new; end $function$`);
          await db.execute(
            sql`create trigger fail_ready before update on plugin_artifacts for each row execute function fail_ready()`,
          );
          expect((await send(next.id, next.token)).status).toBe(503);
          expect(await db.select().from(pluginSubmission).where(eq(pluginSubmission.artifactId, next.id))).toHaveLength(
            0,
          );
          const count = puts;
          await db.execute(sql`drop trigger fail_ready on plugin_artifacts`);
          const recovered = await (await send(next.id, next.token)).json();
          expect(recovered).toMatchObject({ resourceId, status: "pending" });
          expect(puts).toBe(count);
          const rejection = await accounts.request(mod.plugin, "/api/plugins/submissions/" + recovered.id + "/reject", {
            cookie: accounts.cookie, body: { submissionRevision: recovered.revision, operationId: uuid(), reason: "revise notes" },
          });
          expect(rejection.status).toBe(200);
          const revision = await (await intent({ idempotencyKey: uuid(), resourceId, notes: "Revised notes" })).json();
          expect(await (await send(revision.id, revision.token)).json()).toMatchObject({
            status: "pending",
            notes: "Revised notes",
          });
          expect(await (await browser("submissions/" + recovered.id, "GET")).json()).toMatchObject({
            status: "rejected",
            notes: input.notes,
            revision: 2,
          });
          const expired = await (await intent({ idempotencyKey: uuid(), resourceId })).json();
          await db
            .update(pluginArtifact)
            .set({ expiresAt: new Date(0) })
            .where(eq(pluginArtifact.id, expired.id));
          expect((await send(expired.id, expired.token)).status).toBe(410);
        } finally {
          await host?.stop(true);
          store.close();
        }
      });
    } finally {
      await admin.end();
    }
  },
  180_000,
);
