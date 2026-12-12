import { afterAll, expect, test } from "bun:test";
import { openDatabase } from "../db/database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : null;
afterAll(() => database?.client.end());

test.skipIf(!database)("migration keeps identities and definitions, narrows audiences, and preserves withdrawal of current", async () => {
  if (!database) return;
  const sql = await Bun.file(new URL("../../drizzle/0013_system_publications.sql", import.meta.url)).text();
  const statements = sql.split("--> statement-breakpoint");
  const first = statements.findIndex((statement) => statement.includes("WITH ranked AS"));
  expect(first).toBeGreaterThan(0);
  const own = "10000000-0000-4000-a000-000000000001", other = "10000000-0000-4000-a000-000000000002";
  const skill = "20000000-0000-4000-a000-000000000001", collision = "20000000-0000-4000-a000-000000000002";
  const model = "20000000-0000-4000-a000-000000000003", initial = "30000000-0000-4000-a000-000000000001";
  const latest = "30000000-0000-4000-a000-000000000002", modelVersion = "30000000-0000-4000-a000-000000000003";
  await database.client.begin(async (tx) => {
    for (const table of ["enterprise_resources", "resource_versions", "publication_events", "system_resources", "system_resource_versions", "system_publication_events"]) {
      await tx`create temporary table ${tx(table)} (like public.${tx(table)} including all) on commit drop`;
    }
    // Replay the 0013 backfill against its own schema, before the ACL migration dropped this column.
    await tx`alter table system_resources add column organization_ids jsonb default '[]'::jsonb`;
    await tx`insert into enterprise_resources (id, organization_id, kind, key, name, audience) values
      (${skill}, ${own}, 'skill', 'shared', 'Original', null),
      (${collision}, ${other}, 'skill', 'shared', 'Duplicate', '["member-only"]'),
      (${model}, ${own}, 'model', 'legacy-model', 'Model', null)`;
    await tx`insert into resource_versions (id, resource_id, number, definition, withdrawn_at) values
      (${initial}, ${skill}, 1, '{"variant":"first"}', null),
      (${latest}, ${skill}, 2, '{"variant":"latest"}', now()),
      (${modelVersion}, ${model}, 1, '{"alias":"legacy-model"}', null)`;
    const [event] = await tx`insert into publication_events (resource_id, version_id, user_id, operation)
      values (${skill}, ${latest}, 'migration-test-user', 'withdraw') returning id`;
    for (const statement of statements.slice(first)) await tx.unsafe(statement);
    expect([...(await tx`select id, key, organization_ids, current_version_id from system_resources order by id`)]).toEqual([
      { id: skill, key: "shared", organization_ids: [own], current_version_id: latest },
      { id: collision, key: "migrated-" + collision.replaceAll("-", ""), organization_ids: [], current_version_id: null },
    ]);
    expect([...(await tx`select id, definition, withdrawn_at is not null as withdrawn from system_resource_versions order by number`)]).toEqual([
      { id: initial, definition: { variant: "first" }, withdrawn: false },
      { id: latest, definition: { variant: "latest" }, withdrawn: true },
    ]);
    expect([...(await tx`select id, version_id, operation from system_publication_events`)]).toEqual([
      { id: event!.id, version_id: latest, operation: "withdraw" },
    ]);
    expect((await tx`select id from enterprise_resources`).map(({ id }) => id)).toEqual([model]);
    expect((await tx`select id from resource_versions`).map(({ id }) => id)).toEqual([modelVersion]);
  });
});
