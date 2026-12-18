import { syncAuthorization } from "@mothership/authorization";
import { fileURLToPath } from "node:url";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { ConfigurationError, runOperatorCommand } from "../operator-errors";
import { openDatabase } from "./database";

await runOperatorCommand("DATABASE_OPEN", async stage => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new ConfigurationError("CONFIG_DATABASE_URL_REQUIRED");
  const { db, client } = openDatabase(url);
  try {
    stage("MIGRATION");
    try {
      await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../drizzle/", import.meta.url)) });
    } catch (error) {
      // P0001 is generic. Identify the immutable 0003 guard statement without parsing
      // translated exception text, logging SQL or rewriting an applied migration.
      if (error instanceof DrizzleQueryError && error.cause && "code" in error.cause && error.cause.code === "P0001" &&
          new Bun.CryptoHasher("sha256").update(error.query).digest("hex") ===
            "ec9132c9491523a96cf60459cc7d1f3bde24230a4c8fac91f1f1f9b627d42424")
        stage("MIGRATION_BLOCKED");
      throw error;
    }
    stage("AUTHORIZATION_SYNC");
    await syncAuthorization(db);
    stage("DATABASE_CLOSE");
  } finally {
    await client.end();
  }
});
