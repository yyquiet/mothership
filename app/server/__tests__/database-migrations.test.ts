import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;

test.skipIf(!url)("an empty database records each migration once across repeated runs", async () => {
  const admin = openDatabase(url!);
  try {
    await using database = await temporaryDatabase(url!, admin.client);
    const config = { migrationsFolder: fileURLToPath(new URL("../../drizzle/", import.meta.url)) };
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
