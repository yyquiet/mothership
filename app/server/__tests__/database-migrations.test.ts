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

test.skipIf(!url)("theme preferences distinguish following, built-in Forest and an external installation", async () => {
  const admin = openDatabase(url!);
  try {
    await using database = await temporaryDatabase(url!, admin.client);
    const { db } = database;
    await db.execute(sql`insert into console_extension (key) values ('external')`);
    await db.execute(sql`insert into console_extension_theme_preference (user_id,key)
      values ('one',null),('two','external')`);
    await migrate(db, { migrationsFolder });
    expect([...(await db.execute(sql`select * from console_extension_theme_preference order by user_id`))])
      .toEqual([{ user_id: "one", key: null }, { user_id: "two", key: "external" }]);
    await expect(db.execute(sql`insert into console_extension_theme_preference (user_id,key)
      values ('three','unknown')`).execute()).rejects.toMatchObject({ cause: { code: "23503" } });
  } finally {
    await admin.client.end();
  }
});

test.skipIf(!url)("0015 upgrades the pre-theme schema once, preserving existing brands and model diagnostics", async () => {
  const admin = openDatabase(url!);
  const previous = await mkdtemp(join(tmpdir(), "mothership-before-themes-"));
  try {
    const journal = await Bun.file(join(migrationsFolder, "meta/_journal.json")).json();
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 15);
    await mkdir(join(previous, "meta"));
    await writeFile(join(previous, "meta/_journal.json"), JSON.stringify(journal));
    for (const { tag } of journal.entries) await copyFile(join(migrationsFolder, tag + ".sql"), join(previous, tag + ".sql"));
    await using database = await temporaryDatabase(url!, admin.client, previous);
    const { db } = database;
    await db.execute(sql`insert into console_extension (key, revision) values ('acme', 4)`);
    await db.execute(sql`insert into gateway_models (name, alias, config, api_key_ciphertext, last_error)
      values ('name', 'existing', '{}', '', '模型网关同步失败，请确认 LiteLLM 服务与数据库可用后重试。')`);
    const models = () => db.execute(sql`select * from gateway_models`);
    const original = [...await models()];
    for (let attempt = 0; attempt < 2; attempt++) await migrate(db, { migrationsFolder });
    expect([...await models()]).toEqual(original);
    expect((await db.execute(sql`select revision from console_extension where key = 'acme'`))[0]?.revision).toBe(4);
    expect((await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`))[0]?.n)
      .toBe(readMigrationFiles({ migrationsFolder }).length);
    await db.execute(sql`insert into console_extension_theme_policy (id, revision, default_key) values (1, 1, 'acme')`);
    expect((await db.execute(sql`select allowed_keys from console_extension_theme_policy`))[0]?.allowed_keys).toEqual([]);
    await expect(db.execute(sql`insert into console_extension_theme_policy (id, revision) values (2, 1)`).execute())
      .rejects.toMatchObject({ cause: { code: "23514" } });
    await db.execute(sql`insert into console_extension_theme_preference (user_id, key) values ('forest', null), ('acme', 'acme')`);
  } finally {
    await admin.client.end();
    await rm(previous, { recursive: true, force: true });
  }
});
