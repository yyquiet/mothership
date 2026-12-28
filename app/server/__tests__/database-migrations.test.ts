import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL("../../drizzle/", import.meta.url));

test.skipIf(!url)("workspace migration blocks repeated upgrades without losing member choices or the old schema", async () => {
  const admin = openDatabase(url!);
  const previous = await mkdtemp(join(tmpdir(), "mothership-before-workspace-preferences-"));
  try {
    // Build the actual pre-0003 database without changing the repository journal.
    const journal = await Bun.file(join(migrationsFolder, "meta/_journal.json")).json();
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 3);
    await mkdir(join(previous, "meta"));
    await writeFile(join(previous, "meta/_journal.json"), JSON.stringify(journal));
    for (const { tag } of journal.entries) await copyFile(join(migrationsFolder, tag + ".sql"), join(previous, tag + ".sql"));
    await using database = await temporaryDatabase(url!, admin.client, previous);
    const { db } = database;
    const { scope } = await enterpriseFixture(db);
    await db.execute(sql`insert into dsh_resource_preferences (organization_id, member_id, resource_id, enabled, revision)
      values (${scope.organizationId}, ${scope.memberId}, gen_random_uuid(), false, 7)`);
    const snapshot = async () => ({
      rows: [...await db.execute(sql`select * from dsh_resource_preferences`)],
      constraints: [...await db.execute(sql`select pg_get_constraintdef(oid) from pg_constraint
        where conrelid = 'dsh_resource_preferences'::regclass order by conname`)],
      history: [...await db.execute(sql`select * from drizzle.__drizzle_migrations order by id`)],
    });
    const before = await snapshot();
    const command = Bun.spawn([process.execPath, "--no-env-file", fileURLToPath(new URL("../db/migrate.ts", import.meta.url))], {
      env: { DATABASE_URL: database.url }, stdout: "ignore", stderr: "pipe",
    });
    const message = await new Response(command.stderr).text();
    expect(await command.exited).toBe(1);
    expect(message).toContain("[MIGRATION_BLOCKED] Migration 0003_workspace_preferences");
    expect(message).toContain("Data was preserved. See docs/operations/deployment.md.");
    expect(message).not.toMatch(/LOCK TABLE|RAISE EXCEPTION|postgres:\/\//);
    expect(await snapshot()).toEqual(before);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(migrate(db, { migrationsFolder })).rejects.toMatchObject({
        cause: { code: "P0001", message: expect.stringContaining("0003_workspace_preferences 检测到已有资源偏好") },
      });
      expect(await snapshot()).toEqual(before);
    }
  } finally {
    await admin.client.end();
    await rm(previous, { recursive: true, force: true });
  }
});

test.skipIf(!url)("an empty database records each migration once across repeated runs", async () => {
  const admin = openDatabase(url!);
  try {
    await using database = await temporaryDatabase(url!, admin.client);
    const config = { migrationsFolder };
    const expected = readMigrationFiles(config).map(({ hash, folderMillis }) => ({
      hash,
      created_at: String(folderMillis),
    }));
    const history = async () => [
      ...(await database.db.execute(sql`select hash, created_at::text from drizzle.__drizzle_migrations order by id`)),
    ];
    expect(await history()).toEqual(expected);
    await migrate(database.db, config);
    expect(await history()).toEqual(expected);
  } finally {
    await admin.client.end();
  }
});

test.skipIf(!url)("fresh installs omit the retired organization publication tables and permissions", async () => {
  const admin = openDatabase(url!);
  try {
    await using database = await temporaryDatabase(url!, admin.client);
    const tables = await database.db.execute(sql`
      select tablename from pg_tables where schemaname = 'public'
      and tablename in ('enterprise_resources', 'resource_versions', 'publication_events', 'model_grants')
    `);
    expect([...tables]).toEqual([]);
    const permissions = await database.db.execute(sql`select key from permissions where key like 'catalog.%'`);
    expect([...permissions]).toEqual([]);
  } finally {
    await admin.client.end();
  }
});

test.skipIf(!url)("从 0007 逐步升级，新增运行清理状态时保留 0009 的结构化失败和调度原因", async () => {
  const admin = openDatabase(url!);
  const previous = await mkdtemp(join(tmpdir(), "mothership-from-0007-"));
  try {
    const journal = await Bun.file(join(migrationsFolder, "meta/_journal.json")).json();
    await mkdir(join(previous, "meta"));
    async function through(index: number) {
      const entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= index);
      await writeFile(join(previous, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
      for (const { tag } of entries) await copyFile(join(migrationsFolder, tag + ".sql"), join(previous, tag + ".sql"));
    }
    await through(7);
    await using database = await temporaryDatabase(url!, admin.client, previous);
    const { db } = database;
    await through(9);
    await migrate(db, { migrationsFolder: previous });
    expect((await db.execute(sql`select count(*)::int as count from pg_constraint
      where conrelid = 'console_extension_config'::regclass and contype in ('p','u','f')`))[0]?.count).toBe(3);
    await db.execute(sql`insert into console_extension (key, failure)
      values ('demo', '{"code":"EXTENSION_GROUP_CONFLICT","params":{"group":"common"}}'::jsonb)`);
    await db.execute(sql`insert into console_extension_config (installation_id, scope, owner_id, revision, sealed)
      select id, 'user', 'owner', 1, 'fixture' from console_extension where key = 'demo'`);
    await db.execute(sql`with task as (insert into scheduler_task (source, owner_id, key) values ('builtin','test','daily') returning id)
      insert into scheduler_run (id, task_id, owner, title, version, trigger, status, reason_code, scheduled_at)
      select gen_random_uuid(), id, 'test', 'Daily', '1', 'manual', 'failed', 'SCHEDULER_FAILED', now() from task`);
    await migrate(db, { migrationsFolder });
    const snapshot = (await db.execute(sql`select failure, runtime_cleanup, reason_code
      from console_extension cross join scheduler_run where console_extension.key = 'demo'`))[0];
    expect(snapshot).toEqual({
      failure: { code: "EXTENSION_GROUP_CONFLICT", params: { group: "common" } },
      reason_code: "SCHEDULER_FAILED",
      runtime_cleanup: null,
    });
  } finally {
    await admin.client.end();
    await rm(previous, { recursive: true, force: true });
  }
});

test.skipIf(!url)("目录解耦迁移保留有效绑定和历史审计，不恢复旧修订已失效的快照或策略", async () => {
  const admin = openDatabase(url!);
  const previous = await mkdtemp(join(tmpdir(), "mothership-from-0014-"));
  try {
    const journal = await Bun.file(join(migrationsFolder, "meta/_journal.json")).json();
    const entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= 14);
    await mkdir(join(previous, "meta"));
    await writeFile(join(previous, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const { tag } of entries) await copyFile(join(migrationsFolder, tag + ".sql"), join(previous, tag + ".sql"));
    await using database = await temporaryDatabase(url!, admin.client, previous);
    const { db } = database;
    const id = crypto.randomUUID(), stale = crypto.randomUUID(), digest = "a".repeat(64);
    await db.execute(sql`insert into directory_sources
      (id,name,digest,generation,config_revision,active,knowledge_policy,snapshot_digest,snapshot_config,revision)
      values (${id},'current',${digest},'1','2',true,true,${digest},'2',9),
             (${stale},'stale',${digest},'1','2',true,true,${digest},'1',9)`);
    const condition = { sourceId: id, digest, kind: "group", externalId: "sales" };
    const policy = JSON.stringify({ ...condition, configRevision: "2" });
    await db.execute(sql`insert into resource_policies (resource_id,revision,policy) values
      (gen_random_uuid(),1,${policy}::jsonb), (gen_random_uuid(),2,${JSON.stringify({ ...condition, configRevision: "1" })}::jsonb),
      (gen_random_uuid(),3,null)`);
    await db.execute(sql`insert into directory_policy_events (actor_id, resource_id, operation, revision, candidate, fingerprint)
      values ('admin',gen_random_uuid(),'apply',1,${policy}::jsonb,'approved')`);
    await migrate(db, { migrationsFolder });
    await migrate(db, { migrationsFolder });
    const policies = await db.execute(sql`select policy from resource_policies order by revision`);
    expect(policies.map(row => row.policy)).toEqual([condition, { ...condition, digest: null }, null]);
    const sources = await db.execute(sql`select snapshot_digest, revision from directory_sources order by name`);
    expect([...sources]).toEqual([{ snapshot_digest: digest, revision: 9 }, { snapshot_digest: null, revision: 9 }]);
    expect((await db.execute(sql`select candidate from directory_policy_events`))[0].candidate).toEqual(JSON.parse(policy));
  } finally {
    await admin.client.end();
    await rm(previous, { recursive: true, force: true });
  }
});
