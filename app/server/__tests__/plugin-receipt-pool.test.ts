import { expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createIdentityModule } from "@mothership/identity";
import { createSystemPublications } from "@mothership/publications";
import { createCluster, createSandboxesModule, resourceKey } from "@mothership/sandboxes";
import {
  createPreviewWorkspace,
  replacePreviewInstance,
  setPreviewWorkspaceState,
} from "@mothership/sandboxes/testing";
import { workbenchIdentityFixture } from "@mothership/identity/testing";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createPluginsModule } from "@mothership/plugins";
import * as runtimeAccess from "../workbench/plugin-runtime";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
for (const max of [1, 2]) {
  test.skipIf(!url)(
    "production receipt commit fits a pool of " + max,
    async () => {
      expect(typeof runtimeAccess.pluginRuntimeAccess).toBe("function");
      const admin = openDatabase(url!).client;
      await using cleanup = new AsyncDisposableStack();
      cleanup.defer(() => admin.end());
      await using catalog = await temporaryDatabase(url!, admin);
      const client = postgres(catalog.url, { max });
      await using pool = new AsyncDisposableStack();
      pool.defer(() => client.end({ timeout: 1 }));
      const db = drizzle(client);
      const account = await enterpriseFixture(db);
      const secret = crypto.randomUUID();
      const identity = createIdentityModule({ db, baseURL: "http://localhost", secret });
      const { service } = createSandboxesModule({
        db,
        identity,
        image: "test",
        persistent: true,
        cluster: createCluster({
          url: new URL("http://127.0.0.1:1"),
          key: "test",
          poolId: "test",
          cpu: 1,
          memoryMb: 512,
          diskGb: 1,
          relaySecret: secret,
        }),
      });
      const { instance, workspaceId } = await createPreviewWorkspace(db, account.scope, "test");
      const access = runtimeAccess.pluginRuntimeAccess(secret, service, identity);
      const mod = createPluginsModule({
        db,
        identity,
        objectStore: null,
        compatibility: pluginCompatibility,
        verifyUploadProof: async () => false,
        ...access,
      });
      const store = createSystemPublications<{ fixture: boolean }>({ db, identity, kind: "plugin" });
      const resource = await store.create(account.actor, { key: "test", name: "Test", definition: { fixture: true } });
      const version = await store.publishDraft(account.actor, resource.id, resource.revision);
      const body = {
        resourceId: resource.id,
        versionId: version.id,
        userEnabled: true,
        observed: "running",
        policy: "allowed",
        generation: 1,
        operationId: crypto.randomUUID(),
      };
      const post = (id: string, input: BodyInit = JSON.stringify(body)) =>
        mod.plugin.handle(
          new Request("http://localhost/api/v1/runtime/plugins/receipts", {
            method: "POST",
            headers: { authorization: "Bearer " + resourceKey(secret, id), "content-type": "application/json" },
            body: input,
          }),
        );
      // A zero-buffer stream changes the real binding after preflight, when the endpoint starts reading the request.
      const afterPreflight = (change: () => Promise<void>) =>
        new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              await change();
              controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        );
      const first = await post(instance);
      expect(first.status).toBe(200);
      const installed = await first.json();
      expect(installed).toMatchObject({ resourceId: resource.id, workspaceId, instanceId: instance, fresh: true });
      if (max === 2) {
        const heartbeats = await Promise.all(Array.from({ length: 4 }, () => post(instance)));
        for (const beat of heartbeats) {
          expect(beat.status).toBe(200);
          expect(await beat.json()).toMatchObject({ id: installed.id, operationId: body.operationId, generation: 1 });
        }
      }
      const userId = (await identity.directory.member(account.scope))!.userId;
      const scope = { ...account.scope, userId, instanceId: instance, workspaceId };
      const duringRestart = await post(
        instance,
        afterPreflight(() => setPreviewWorkspaceState(db, workspaceId, "restart")),
      );
      expect(duringRestart.status).toBe(503);
      await setPreviewWorkspaceState(db, workspaceId, "ready");
      let replacement = "";
      const oldRequest = await post(
        instance,
        afterPreflight(async () => {
          replacement = await replacePreviewInstance(db, workspaceId);
        }),
      );
      expect(oldRequest.status).toBe(403);
      expect(await db.transaction((tx) => access.lockReceiptWorkspace(tx, scope))).toBe(false);
      expect((await post(instance)).status).toBe(403);
      const current = await post(replacement);
      expect(current.status).toBe(200);
      expect(await current.json()).toMatchObject({ id: installed.id, instanceId: replacement });
      const suspended = await post(
        replacement,
        afterPreflight(async () => {
          await workbenchIdentityFixture(db).memberActive(account.scope.memberId, false);
        }),
      );
      expect(suspended.status).toBe(403);
      expect(await db.transaction((tx) => access.lockReceiptWorkspace(tx, { ...scope, instanceId: replacement }))).toBe(
        false,
      );
      expect((await post(replacement)).status).toBe(403);
    },
    10000,
  );
}
