import { expect, test } from "bun:test";
import { createPluginsModule } from "@mothership/plugins";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createS3ObjectStore } from "@mothership/oss";
import { openDatabase } from "../db/database";
import { createApp } from "../app";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { withRustfs } from "./rustfs-fixture";
import { fixtureBundle, fixtureComposedBundle } from "./plugin-upload-fixture";
import { restoredPluginDigest } from "./plugin-restore-fixture";

const base = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const sha256 = (bytes: string | Uint8Array) => Bun.CryptoHasher.hash("sha256", bytes, "hex");

for (const composition of [false, true]) test.skipIf(!base || process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP !== "1")(
  `published ${composition ? "composed Bundle" : "upload"} stays immutable through independent organization grants, activation and revocation`,
  async () => {
    const admin = openDatabase(base!).client;
    try {
      await using isolated = await temporaryDatabase(base!, admin);
      const accounts = await enterpriseFixture(isolated.db),
        outsider = await enterpriseFixture(isolated.db);
      const scope = async (user: typeof accounts): Promise<PluginWorkspaceIdentity> => ({
        ...user.scope,
        userId: (await user.identity.directory.member(user.scope))!.userId,
        workspaceId: crypto.randomUUID(),
        instanceId: crypto.randomUUID(),
      });
      const author = await scope(accounts),
        other = await scope(outsider);
      await withRustfs(async (rustfs) => {
        expect((await rustfs.runInit()).code).toBe(0);
        const store = createS3ObjectStore(await rustfs.appConfig());
        try {
          const proofs = new Map<string, string>();
          const memberToken = crypto.randomUUID(),
            otherToken = crypto.randomUUID();
          const mod = createPluginsModule({
            db: isolated.db,
            objectStore: store,
            identity: accounts.identity,
            compatibility: pluginCompatibility,
            verifyUploadProof: async (binding) =>
              binding.workspaceId === author.workspaceId && proofs.get(binding.uploadId) === binding.proofId,
            resolveRuntime: async (req) => {
              const token = req.headers.get("authorization");
              return token === "Bearer " + memberToken ? author : token === "Bearer " + otherToken ? other : null;
            },
          });
          const app = createApp(mod.plugin);
          const consoleRequest = (path: string, method = "GET", body?: unknown) =>
            accounts.request(app, "/api/plugins" + path, { method, body, cookie: accounts.cookie });
          const runtime = (path: string, token = memberToken, body?: unknown) =>
            accounts.request(app, "/api/v1/runtime/plugins" + path, { bearer: token, body });
          const fixture = composition ? fixtureComposedBundle : fixtureBundle;
          const { input, bytes } = await fixture();
          async function submit(
            metadata: Omit<typeof input, "resourceId"> & { resourceId: string | null },
            archive: Uint8Array,
          ) {
            const intent = await mod.browser(
              new Request("http://localhost/api/v1/workbench/plugins/upload-intents", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(metadata),
              }),
              {
                identity: author,
                verify: async () => true,
                issueProof: (id) => {
                  const proof = crypto.randomUUID();
                  proofs.set(id, proof);
                  return proof;
                },
              },
            );
            expect(intent.status).toBe(201);
            const { id, token } = await intent.json();
            const put = await app.handle(
              new Request("http://localhost/api/v1/runtime/plugins/uploads/" + id, {
                method: "PUT",
                headers: { authorization: "PluginUpload " + token },
                body: Buffer.from(archive),
              }),
            );
            return { id, put };
          }
          const { id, put } = await submit(input, bytes);
          expect(put.status).toBe(200);
          const submission = (await put.json()).data;
          if (composition) expect(submission.definition.components.items.map((row: { id: string }) => row.id)).toEqual(["reader", "risk"]);
          const review = "/submissions/" + submission.id;
          expect((await (await consoleRequest(review)).json()).data).toMatchObject({
            status: "pending",
            artifactId: id,
            authorId: author.userId,
          });
          const approve = {
            submissionId: submission.id,
            submissionRevision: submission.revision,
            resourceRevision: null,
            artifactSha256: input.sha256,
            operationId: crypto.randomUUID(),
          };
          const approved = await consoleRequest(review + "/approve", "POST", approve);
          expect(approved.status).toBe(200);
          const history = await mod.browser(new Request("http://localhost/api/v1/workbench/plugins/author-targets"), { identity: author, verify: async () => true, issueProof: () => null });
          expect(history.status).toBe(200);
          expect(await history.json()).toEqual(expect.arrayContaining([expect.objectContaining({ packageName: input.packageName, name: input.name, highest: "1.0.0", pendingId: null })]));
          const hidden = await mod.browser(new Request("http://localhost/api/v1/workbench/plugins/author-targets"), { identity: other, verify: async () => true, issueProof: () => null });
          expect(await hidden.json()).toEqual([]);
          const version = (await approved.json()).data,
            entry = "/" + version.resourceId;
          const download = "/catalog" + entry + "/versions/" + version.id + "/download";
          const first = (await (await consoleRequest(entry)).json()).data;
          expect(first).toMatchObject({ enabled: false, organizationIds: [], currentVersionId: version.id });
          expect((await runtime(download)).status).toBe(404);
          const patch = async (path: string, body: unknown) => {
            const res = await consoleRequest(entry + path, "PATCH", body);
            expect(res.status).toBe(200);
            return (await res.json()).data;
          };
          const granted = await patch("/organizations", {
            revision: first.revision,
            organizationIds: [author.organizationId],
          });
          expect((await runtime(download)).status).toBe(404);
          const active = await patch("/enabled", { revision: granted.revision, enabled: true });
          const file = await runtime(download);
          expect(file.status).toBe(200);
          expect(sha256(new Uint8Array(await file.arrayBuffer()))).toBe(input.sha256);
          expect((await runtime(download, otherToken)).status).toBe(404);
          const update = await fixture("New candidate", "1.1.0");
          const next = { ...update.input, resourceId: version.resourceId };
          const corrupt = await submit(
            { ...next, sha256: "0".repeat(64), idempotencyKey: crypto.randomUUID() },
            update.bytes,
          );
          expect(corrupt.put.status).toBe(422);
          expect((await (await consoleRequest(entry)).json()).data).toEqual(active);
          const candidate = await submit(next, update.bytes);
          expect(candidate.put.status).toBe(200);
          const pending = (await candidate.put.json()).data;
          const staleReview = await consoleRequest("/submissions/" + pending.id + "/approve", "POST", {
            submissionId: pending.id,
            submissionRevision: pending.revision,
            resourceRevision: active.revision - 1,
            artifactSha256: next.sha256,
            operationId: crypto.randomUUID(),
          });
          expect(staleReview.status).toBe(409);
          expect((await (await consoleRequest(entry)).json()).data).toEqual(active);
          expect((await (await consoleRequest("/submissions/" + pending.id)).json()).data).toMatchObject({
            status: "pending",
          });
          if (process.env.MOTHERSHIP_TEST_PLUGIN_RESTORE === "1") {
            expect(await restoredPluginDigest(rustfs, isolated.url, author, download)).toBe(input.sha256);
            await rustfs.start();
          }
          await patch("/organizations", { revision: active.revision, organizationIds: [] });
          expect((await runtime(download)).status).toBe(404);
          const items = [{ resourceId: version.resourceId, versionId: version.id }];
          const policy = await runtime("/policy", memberToken, {
            format: 1,
            generation: 1,
            items,
            requestDigest: sha256(JSON.stringify(items)),
          });
          expect(policy.status).toBe(200);
          expect((await policy.json()).data).toMatchObject({
            complete: true,
            generation: 1,
            items: [{ ...items[0], allowed: false, reason: "organization" }],
          });
        } finally {
          store.close();
        }
      });
    } finally {
      await admin.end();
    }
  },
  180_000,
);
