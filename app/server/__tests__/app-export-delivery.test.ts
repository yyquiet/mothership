import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createPluginsModule, defaultArchiveLimits, exportRoutes } from "@mothership/plugins";
import {
  buildStandaloneArchive,
  standaloneDescriptor,
  verifyStandaloneArchive,
} from "@mothership/dsh-integration/standalone";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createCluster, createSandboxesModule } from "@mothership/sandboxes";
import { sandbox } from "@mothership/sandboxes/db";
import { defaultBrand } from "@mothership/ui/brand";
import { createS3ObjectStore } from "@mothership/oss";
import { createApp } from "../app";
import { exportAccess } from "../workbench/export-access";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { fixtureBundle } from "./plugin-upload-fixture";
import { withRustfs } from "./rustfs-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const uuid = () => crypto.randomUUID();
test.skipIf(!url || process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP !== "1")(
  "a real standalone archive round-trips through RustFS and survives source shutdown",
  async () => {
    const admin = openDatabase(url!).client;
    const directory = await mkdtemp(join(tmpdir(), "app-export-test-"));
    try {
      await using isolated = await temporaryDatabase(url!, admin);
      const { db } = isolated;
      const { identity, scope, signInMember } = await enterpriseFixture(db);
      const cookie = await signInMember();
      const cloud = createSandboxesModule({
        db,
        identity,
        image: "test",
        persistent: false,
        cluster: createCluster({
          url: new URL("http://localhost"),
          key: "test",
          poolId: "test",
          cpu: 1,
          memoryMb: 512,
          diskGb: 1,
          relaySecret: "test",
        }),
      });
      const access = exportAccess(identity, cloud.service);
      const owner = (await identity.activeMember(scope.organizationId, scope.memberId))!;
      const host = { ...scope, workspaceId: uuid(), instanceId: uuid(), userId: owner.userId };
      await db.insert(sandbox).values({
        ...scope,
        id: host.workspaceId,
        instanceId: host.instanceId,
        image: "test",
        persistent: false,
        state: "ready",
      });
      const { bytes, input: bundle } = await fixtureBundle();
      const plugin = {
        name: bundle.packageName,
        version: bundle.packageVersion,
        sha256: bundle.sha256,
        size: bundle.size,
        source: "local",
      };
      const brand = defaultBrand;
      const descriptor = () => standaloneDescriptor(brand);
      const app = { name: "Contract Assistant", version: "1.0.0", description: "Test application" };
      const input = { ...app, ...(await descriptor()), plugins: [plugin] };
      const output = join(directory, "package.tar.gz");
      const archive = await buildStandaloneArchive({ ...app, brand, plugins: [{ ...plugin, bytes }], output });
      await withRustfs(async (fixture) => {
        expect((await fixture.runInit()).code).toBe(0);
        const store = createS3ObjectStore(await fixture.appConfig());
        try {
          const proof = uuid();
          let online = true;
          const resolveRuntime = async (r: Request) =>
            online && r.headers.get("authorization") === "Bearer test" ? host : null;
          const service = createPluginsModule({
            db,
            identity,
            compatibility: pluginCompatibility,
            objectStore: store,
            resolveRuntime,
            verifyUploadProof: async (binding) => online && binding.proofId === proof,
            appExports: {
              descriptor,
              verifyWorkspace: access.verifyWorkspace,
              verifyArchive: (args) => verifyStandaloneArchive({ ...args, brand }),
            },
          }).appExports;
          const routes = exportRoutes({
            ...access,
            service,
            limits: defaultArchiveLimits,
            resolveRuntime,
            brand: async () => ({ brand, brandFallback: false }),
          });
          const api = createApp(routes.plugin);
          const confirm = (previewId: string) =>
            routes.browser(
              new Request("http://localhost/api/v1/workbench/app-exports", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ input, confirmedEnterprise: false, previewId }),
              }),
              { identity: host, verify: async () => online, issueProof: () => proof, workspaceKind: "cloud" },
            );
          const previewId = uuid();
          const claim = async () => {
            const response = await api.handle(
              new Request("http://localhost/api/v1/runtime/app-exports/claims", {
                method: "POST",
                headers: { authorization: "Bearer test", "content-type": "application/json" },
                body: JSON.stringify({ previewId }),
              }),
            );
            expect(response.status).toBe(200);
            return (await response.json()).data;
          };
          expect(await claim()).toEqual({ state: "waiting" });
          const created = await confirm(previewId);
          expect(created.status).toBe(202);
          const resultBody = await created.json();
          expect(resultBody).not.toHaveProperty("handoff");
          const { job } = resultBody;
          const receiptFromHost = await claim();
          expect(receiptFromHost).toMatchObject({ state: "claimed", id: job.id });
          expect(await claim()).toEqual(receiptFromHost);
          const { handoff } = receiptFromHost;
          const headers = { authorization: "Bearer test", "x-mothership-export-token": handoff };
          const runtime = "http://localhost/api/v1/runtime/app-exports/" + job.id;
          const post = (path: string, body: unknown) =>
            api.handle(
              new Request(runtime + path, {
                method: "POST",
                headers: { ...headers, "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
            );
          const receipt = await post("/uploads", { size: archive.bytes, sha256: archive.artifactSha256 });
          expect((await receipt.json()).data).toMatchObject({ received: [] });
          const result = await api.handle(
            new Request(runtime + "/uploads/1", {
              method: "PUT",
              body: Bun.file(output).stream(),
              headers: {
                ...headers,
                "content-type": "application/octet-stream",
                "content-length": String(archive.bytes),
                "x-mothership-part-sha256": archive.artifactSha256,
              },
            }),
          );
          expect(await result.json()).toMatchObject({ data: { part: 1 } });
          const completed = await post("/complete", {});
          expect(await completed.json()).toMatchObject({ data: { status: "ready", sha256: archive.artifactSha256 } });
          expect(await claim()).toEqual({ state: "closed" });
          const repeated = await confirm(uuid());
          expect(repeated.status).toBe(200);
          expect(await repeated.json()).toMatchObject({ job: { id: job.id } });
          online = false;
          await db.update(sandbox).set({ state: "stopped", instanceId: null }).where(eq(sandbox.id, host.workspaceId));
          const query = new URLSearchParams({
            organizationId: scope.organizationId,
            workspaceId: host.workspaceId,
            source: "cloud",
          });
          const get = (path = "") =>
            api.handle(new Request("http://localhost/api/app-exports" + path + "?" + query, { headers: { cookie } }));
          expect((await (await get()).json()).data.items).toHaveLength(1);
          const download = await get("/" + job.id + "/download");
          expect(download.status).toBe(200);
          expect(download.headers.get("content-disposition")).toMatch(
            /^attachment; filename="contract-assistant-1-0-0-[a-f0-9]{16}\.tar\.gz"$/,
          );
          expect(
            createHash("sha256")
              .update(await download.bytes())
              .digest("hex"),
          ).toBe(archive.artifactSha256);
          await db.delete(sandbox).where(eq(sandbox.id, host.workspaceId));
          expect([403, 404]).toContain((await get("/" + job.id + "/download")).status);
        } finally {
          store.close();
        }
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
      await admin.end();
    }
  },
  180_000,
);
