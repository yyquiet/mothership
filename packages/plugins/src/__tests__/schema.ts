import { expect } from "bun:test";
import { sql, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { pluginArtifact } from "../../db/schema";

/** Exercise the plugin-owned invariants against a clean migrated database. */
export async function assertPluginSchema(db: PostgresJsDatabase) {
  const run = db.execute.bind(db);
  const [id, org, workspace, member, instance, resource, operation] = Array.from({ length: 7 }, () =>
    crypto.randomUUID(),
  );
  const digest = "b".repeat(64);
  const artifact = sql`insert into plugin_artifacts
    (id, object_key, uploader_id, organization_id, workspace_id, member_id, instance_id, token_digest, idempotency_key, target_resource_id, expected_package_name, expected_package_version, submission_name, submission_notes, intent_digest, source_proof_id, expected_sha256, expected_size, expires_at)
    values (${id}, ${"plugins/" + id}, 'author', ${org}, ${workspace}, ${member}, ${instance}, ${digest}, ${operation}, null, 'notes', '1.0.0', 'Notes', 'Release', ${digest}, ${operation}, ${digest}, 128, now())`;
  await run(artifact);
  const [intent] = await db.select().from(pluginArtifact).where(eq(pluginArtifact.id, id));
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
      db.insert(pluginArtifact).values({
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
    sql`workspace_id = null`,
    sql`token_digest = null`,
    sql`source_kind = 'console'`,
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
}
