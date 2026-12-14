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
