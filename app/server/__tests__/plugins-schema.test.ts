import { afterAll, expect, test } from "bun:test";
import { pluginArtifact } from "@mothership/plugins/db";
import { eq, sql } from "drizzle-orm";
import { createIdentityModule } from "@mothership/identity";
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
  const run = database.db.execute.bind(database.db);
  const [id, org, workspace, member, instance, resource, operation] = Array.from({ length: 7 }, () =>
    crypto.randomUUID(),
  );
  const digest = "b".repeat(64);
  const artifact = sql`insert into plugin_artifacts
    (id, object_key, uploader_id, organization_id, workspace_id, member_id, instance_id, token_digest, idempotency_key, target_resource_id, expected_package_name, expected_package_version, submission_name, submission_notes, intent_digest, source_proof_id, expected_sha256, expected_size, expires_at)
    values (${id}, ${"plugins/" + id}, 'author', ${org}, ${workspace}, ${member}, ${instance}, ${digest}, ${operation}, null, 'notes', '1.0.0', 'Notes', 'Release', ${digest}, ${operation}, ${digest}, 128, now())`;
  await run(artifact);
  const [intent] = await database.db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id));
  expect(intent).toMatchObject({
    targetResourceId: null,
    expectedPackageName: "notes",
    expectedPackageVersion: "1.0.0",
    submissionName: "Notes",
    submissionNotes: "Release",
    intentDigest: digest,
    sourceProofId: operation,
  });
  const otherId = crypto.randomUUID();
  await expect(
    Promise.resolve(
      database.db.insert(pluginArtifact).values({
        ...intent!,
        id: otherId,
        objectKey: "plugins/" + otherId,
        tokenDigest: "a".repeat(64),
      }),
    ),
  ).rejects.toMatchObject({ cause: { code: "23505", constraint_name: "plugin_artifact_upload_intent_unique" } });
  await expect(
    Promise.resolve(run(sql`update plugin_artifacts set status = 'ready' where id = ${id}`)),
  ).rejects.toMatchObject({ cause: { code: "23514", constraint_name: "plugin_artifact_ready" } });
  for (const change of [
    sql`submission_name = repeat('n',121)`,
    sql`submission_notes = repeat('n',2001)`,
    sql`intent_digest = 'short'`,
  ]) {
    await expect(
      Promise.resolve(run(sql`update plugin_artifacts set ${change} where id = ${id}`)),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  }
  const submit = () =>
    run(sql`insert into plugin_submissions
    (artifact_id, name, package_name, package_version, notes, definition, author_id, organization_id, workspace_id)
    values (${id}, 'Notes', 'notes', '1.0.0', 'Release', '{}', 'author', ${org}, ${workspace}) returning resource_id, status`);
  expect((await submit())[0]).toMatchObject({ resource_id: null, status: "pending" });
  async function duplicate(operation: Promise<unknown>) {
    await expect(Promise.resolve(operation)).rejects.toMatchObject({ cause: { code: "23505" } });
  }
  await duplicate(submit());
  await run(sql`update plugin_submissions set status = 'withdrawn'`);
  await submit();
  const own = (rid: string, pkg: string) =>
    run(sql`insert into plugin_maintainers(resource_id, package_name, user_id) values (${rid}, ${pkg}, 'author')`);
  await own(resource!, "notes");
  await duplicate(own(crypto.randomUUID(), "notes"));
  await duplicate(own(resource!, "other"));
  const install = () =>
    run(
      sql`insert into plugin_installations(workspace_id, resource_id) values (${workspace}, ${resource}) returning installed_version_id, policy, observed`,
    );
  expect((await install())[0]).toMatchObject({ installed_version_id: null, policy: "unknown", observed: "unknown" });
  await duplicate(install());
  const log = () =>
    run(
      sql`insert into plugin_operations(operation_id, kind, actor_id, target_digest) values (${operation}, 'install', 'author', ${digest})`,
    );
  await log();
  await duplicate(log());
});

test.skipIf(!url)("only a running bound instance resolves to the currently active workspace member", async () => {
  await using database = await temporaryDatabase(url!, admin!);
  const { db } = database;
  const userId = "test-author",
    org = crypto.randomUUID(),
    workspace = crypto.randomUUID(),
    member = crypto.randomUUID(),
    instance = crypto.randomUUID();
  await db.execute(sql`insert into users(id,name,email) values (${userId},'Test','test@example.test')`);
  await db.execute(sql`insert into organizations(id,name) values (${org},'Test')`);
  await db.execute(
    sql`insert into members(id,organization_id,user_id,role) values (${member},${org},${userId},'member')`,
  );
  await db.execute(sql`insert into workspaces(id,organization_id,member_id,instance_id,provider_id,image,state,persistent,expires_at)
    values (${workspace},${org},${member},${instance},'provider','test','ready',true,now()+interval '1 hour')`);
  const identity = createIdentityModule({
    db,
    baseURL: "http://localhost",
    secret: "test-plugin-workspace-identity-secret",
  });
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
      new Request("http://localhost/api/runtime/plugins/context", {
        headers: { authorization: "Bearer " + resourceKey(secret, instance) },
      }),
    );
  for (const transition of [
    sql`operation='restart'`,
    sql`operation='stop'`,
    sql`operation=null, expires_at=now()-interval '1 second'`,
  ]) {
    await db.execute(sql`update workspaces set ${transition} where id=${workspace}`);
    const res = await context();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: "submission-service-unavailable" });
  }
  await db.execute(
    sql`update workspaces set operation='stop', expires_at=now()+interval '1 hour' where id=${workspace}`,
  );
  await db.execute(sql`update members set active=false where id=${member}`);
  const lost = await context();
  expect(lost.status).toBe(403);
  expect(await lost.json()).toEqual({
    code: "PLUGIN_WORKSPACE_DENIED",
    binding: { workspaceId: workspace, instanceId: instance },
  });
  await db.execute(sql`update members set active=true where id=${member}`);
  await db.execute(sql`update workspaces set operation=null where id=${workspace}`);
  expect((await context()).status).toBe(200);
  expect(await service.runtimeIdentity(crypto.randomUUID())).toBeNull();
  await db.execute(sql`update users set active = false where id = ${userId}`);
  expect(await service.runtimeIdentity(instance)).toBeNull();
  expect(await service.runtimeBinding(instance)).toEqual({
    instanceId: instance,
    workspaceId: workspace,
    memberActive: false,
  });
  expect(await service.runtimeBinding(crypto.randomUUID())).toBeNull();
  await db.execute(sql`update users set active = true where id = ${userId}`);
  await db.execute(
    sql`update workspaces set state = 'starting', create_pending = true, operation='start' where id = ${workspace}`,
  );
  expect(await service.runtimeIdentity(instance)).toBeNull();
  expect(await service.runtimeScope(instance)).toEqual({organizationId: org, memberId: member});
  expect(await db.transaction((tx) => service.lockWorkbenchTarget(tx, binding))).toBeNull();
});
