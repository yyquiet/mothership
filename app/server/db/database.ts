import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/** Opens the platform connection pool, owned by the app process. */
export function openDatabase(url: string) {
  const client = postgres(url, { max: 10 });
  return { client, db: drizzle(client) };
}
