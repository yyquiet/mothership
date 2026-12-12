import { afterAll, expect, test } from "bun:test";
import { assertPluginSchema } from "@mothership/plugins/testing";
import { workbenchIdentityFixture } from "@mothership/identity/testing";
import { createPreviewWorkspace, setPreviewWorkspaceState } from "@mothership/sandboxes/testing";
import { enterpriseFixture } from "./enterprise-fixture";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createPluginsModule } from "@mothership/plugins";
import { pluginRuntimeIdentity } from "../workbench/plugin-runtime";
import { createCluster, createSandboxesModule, resourceKey } from "@mothership/sandboxes";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url ? openDatabase(url).client : undefined;
afterAll(() => admin?.end());

test.skipIf(!url)("plugin domain uniqueness and nullable first-publication reference survive migration", async () => {
  await using database = await temporaryDatabase(url!, admin!);
  await assertPluginSchema(database.db);
});

test.skipIf(!url)("only a running bound instance resolves to the currently active workspace member", async () => {
  await using database = await temporaryDatabase(url!, admin!);
  const { db } = database;
  const f = await enterpriseFixture(db),
    identity = f.identity;
  const { organizationId: org, memberId: member } = f.scope;
  const userId = (await identity.directory.member(f.scope))!.userId;
  const { workspaceId: workspace, instance } = await createPreviewWorkspace(db, f.scope, "test");
  const identities = workbenchIdentityFixture(db);
  const { service } = createSandboxesModule({
    db,
    identity,
    cluster: createCluster({
      url: new URL("http://127.0.0.1:1"),
      key: "test",
      poolId: "test",
      cpu: 1,
      memoryMb: 512,
      diskGb: 1,
      relaySecret: "test",
    }),
    image: "test",
    persistent: true,
  });
  expect(await service.runtimeIdentity(instance)).toEqual({
    userId,
    organizationId: org,
    memberId: member,
    workspaceId: workspace,
    instanceId: instance,
  });
  const binding = { organizationId: org, memberId: member, workspaceId: workspace, instanceId: instance };
  await db.transaction(async (tx) => {
    expect(await service.lockWorkbenchTarget(tx, binding)).toMatchObject({ memberId: member, instanceId: instance });
    expect(await service.lockWorkbenchTarget(tx, { ...binding, instanceId: crypto.randomUUID() })).toBeNull();
    expect(await service.lockWorkbenchTarget(tx, { ...binding, memberId: crypto.randomUUID() })).toBeNull();
  });
  const secret = "test-plugin-lifecycle";
  const runtime = createPluginsModule({
    db,
    identity,
    compatibility: pluginCompatibility,
    objectStore: null,
    verifyUploadProof: async () => false,
    resolveRuntime: pluginRuntimeIdentity(secret, service),
  });
  const context = () =>
    runtime.plugin.handle(
      new Request("http://localhost/api/v1/runtime/plugins/context", {
        headers: { authorization: "Bearer " + resourceKey(secret, instance) },
      }),
    );
  for (const transition of ["restart", "stop", "expired"] as const) {
    await setPreviewWorkspaceState(db, workspace, transition);
    const res = await context();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: "submission-service-unavailable" });
  }
  await setPreviewWorkspaceState(db, workspace, "stop");
  await identities.memberActive(member, false);
  const lost = await context();
  expect(lost.status).toBe(403);
  expect(await lost.json()).toEqual({
    code: "PLUGIN_WORKSPACE_DENIED",
    binding: { workspaceId: workspace, instanceId: instance },
  });
  await identities.memberActive(member, true);
  await setPreviewWorkspaceState(db, workspace, "ready");
  expect((await context()).status).toBe(200);
  expect(await service.runtimeIdentity(crypto.randomUUID())).toBeNull();
  await identities.accountActive(userId, false);
  expect(await service.runtimeIdentity(instance)).toBeNull();
  expect(await service.runtimeBinding(instance)).toEqual({
    instanceId: instance,
    workspaceId: workspace,
    memberActive: false,
  });
  expect(await service.runtimeBinding(crypto.randomUUID())).toBeNull();
  await identities.accountActive(userId, true);
  await setPreviewWorkspaceState(db, workspace, "starting");
  expect(await service.runtimeIdentity(instance)).toBeNull();
  expect(await service.runtimeScope(instance)).toEqual({organizationId: org, memberId: member});
  expect(await db.transaction((tx) => service.lockWorkbenchTarget(tx, binding))).toBeNull();
});
