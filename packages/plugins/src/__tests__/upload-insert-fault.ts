import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

/** Make PostgreSQL reject a named upload during INSERT in the caller's disposable test database. */
export async function withRejectedUploadInsert(db: PostgresJsDatabase, run: (name: string) => Promise<void>) {
  await db.execute(sql`alter table plugin_artifacts add constraint lifecycle_test_intent check (submission_name <> 'blocked') not valid`);
  try {
    await run("blocked");
  } finally {
    await db.execute(sql`alter table plugin_artifacts drop constraint lifecycle_test_intent`);
  }
}
