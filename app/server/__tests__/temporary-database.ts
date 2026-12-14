import { syncAuthorization } from "@mothership/authorization";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { openDatabase } from "../db/database";

/** Gives tests with global database operations their own disposable, fully migrated catalog. */
export async function temporaryDatabase(baseURL: string, admin: ReturnType<typeof openDatabase>["client"],
  migrationsFolder = fileURLToPath(new URL("../../drizzle/", import.meta.url))) {
  const name = "mothership_test_" + crypto.randomUUID().replaceAll("-", "");
  const url = new URL(baseURL);
  url.pathname = `/` + name;
  await admin`create database ${admin(name)}`;
  const { db, client } = openDatabase(url.href);
  const dispose = async () => {
    await client.end();
    await admin`drop database ${admin(name)}`;
  };
  try {
    await migrate(db, { migrationsFolder });
    await syncAuthorization(db);
    return { db, url: url.href, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
