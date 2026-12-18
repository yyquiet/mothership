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

test.skipIf(!url)("0009 preserves legacy descriptions, supports dual writes and allows old clients to write again", async () => {
  const admin = openDatabase(url!);
  const previous = await mkdtemp(join(tmpdir(), "mothership-before-error-codes-"));
  try {
    const journal = await Bun.file(join(migrationsFolder, "meta/_journal.json")).json();
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 9);
    await mkdir(join(previous, "meta"));
    await writeFile(join(previous, "meta/_journal.json"), JSON.stringify(journal));
    for (const { tag } of journal.entries) await copyFile(join(migrationsFolder, tag + ".sql"), join(previous, tag + ".sql"));
    await using database = await temporaryDatabase(url!, admin.client, previous);
    const { db } = database;
    await db.execute(sql`insert into console_extension (key, failure) values ('old', '归档读取失败')`);
    await db.execute(sql`with task as (insert into scheduler_task (source, owner_id, key) values ('builtin','test','daily') returning id)
      insert into scheduler_run (id, task_id, owner, title, version, trigger, status, reason, scheduled_at)
      select gen_random_uuid(), id, 'test', 'Daily', '1', 'manual', 'failed', '任务执行失败，请检查配置与授权', now() from task`);
    await migrate(db, { migrationsFolder });
    const snapshot = async () => (await db.execute(sql`select failure, failure_code, reason, reason_code
      from console_extension cross join scheduler_run where console_extension.key = 'old'`))[0];
    expect(await snapshot()).toEqual({ failure: "归档读取失败", failure_code: null, reason: "任务执行失败，请检查配置与授权", reason_code: null });
    await db.execute(sql`update console_extension set failure_code = 'EXTENSION_ARCHIVE_READ_FAILED'`);
    await db.execute(sql`update scheduler_run set reason_code = 'SCHEDULER_FAILED'`);
    await migrate(db, { migrationsFolder });
    expect(await snapshot()).toMatchObject({ failure_code: "EXTENSION_ARCHIVE_READ_FAILED", reason_code: "SCHEDULER_FAILED" });
    await db.execute(sql`insert into console_extension (key, failure) values ('old-client', '归档读取失败')`);
    expect((await db.execute(sql`select failure_code from console_extension where key = 'old-client'`))[0].failure_code).toBeNull();
  } finally {
    await admin.client.end();
    await rm(previous, { recursive: true, force: true });
  }
});

test.skipIf(!url)("pre-merge error-code databases keep their diagnostics and gain scoped configuration on upgrade", async () => {
  const admin = openDatabase(url!);
  const previous = await mkdtemp(join(tmpdir(), "mothership-legacy-error-codes-"));
  try {
    const journal = await Bun.file(join(migrationsFolder, "meta/_journal.json")).json();
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 8);
    await mkdir(join(previous, "meta"));
    for (const { tag } of journal.entries) await copyFile(join(migrationsFolder, tag + ".sql"), join(previous, tag + ".sql"));
    journal.entries.push({ idx: 8, version: "7", when: 1797530866529, tag: "0008_business_error_codes", breakpoints: true });
    await writeFile(join(previous, "meta/_journal.json"), JSON.stringify(journal));
    await writeFile(join(previous, "0008_business_error_codes.sql"),
      'ALTER TABLE "console_extension" ADD COLUMN "failure_code" text;--> statement-breakpoint\n' +
      'ALTER TABLE "scheduler_run" ADD COLUMN "reason_code" text;');
    await using database = await temporaryDatabase(url!, admin.client, previous);
    const { db } = database;
    await db.execute(sql`insert into console_extension (key, failure_code) values ('old', 'EXTENSION_SAFE_MODE')`);
    await migrate(db, { migrationsFolder });
    await db.execute(sql`insert into console_extension_config (installation_id, scope, owner_id, revision, sealed)
      select id, 'user', 'owner', 1, 'fixture' from console_extension where key = 'old'`);
    await migrate(db, { migrationsFolder });
    expect([...(await db.execute(sql`select e.failure_code, c.sealed from console_extension e
      join console_extension_config c on e.id = c.installation_id`))]).toEqual([{ failure_code: "EXTENSION_SAFE_MODE", sealed: "fixture" }]);
    expect((await db.execute(sql`select count(*)::int as count from pg_constraint
      where conrelid = 'console_extension_config'::regclass and contype in ('p','u','f')`))[0]?.count).toBe(3);
  } finally {
    await admin.client.end();
    await rm(previous, { recursive: true, force: true });
  }
});
