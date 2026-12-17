import { syncAuthorization } from "@mothership/authorization";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { ConfigurationError, runOperatorCommand } from "../operator-errors";
import { openDatabase } from "./database";

await runOperatorCommand("DATABASE_OPEN", async stage => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new ConfigurationError("请设置 DATABASE_URL。", "Set DATABASE_URL before running migrations.");
  const { db, client } = openDatabase(url);
  try {
    stage("MIGRATION");
    await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../drizzle/", import.meta.url)) });
    stage("AUTHORIZATION_SYNC");
    await syncAuthorization(db);
    stage("DATABASE_CLOSE");
  } finally {
    await client.end();
  }
});
