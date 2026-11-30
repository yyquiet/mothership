import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { account, session, user, verification } from "../../db/schema";
import type { IdentityDependencies } from "../types";

/** Builds Better Auth against the regular database or an invitation's transaction. */
export function createAuthFactory({ baseURL, secret }: Omit<IdentityDependencies, "db">) {
  return (connection: PostgresJsDatabase) => betterAuth({
    baseURL, secret, emailAndPassword: { enabled: true }, rateLimit: { enabled: true },
    database: drizzleAdapter(connection, { provider: "pg", schema: { user, session, account, verification } }),
    databaseHooks: { session: { create: { before: async (value) => {
      const [owner] = await connection.select({ active: user.active }).from(user).where(eq(user.id, value.userId));
      if (!owner?.active) throw new APIError("UNAUTHORIZED", {
        code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password",
      });
    } } } },
    // Better Auth otherwise skips origin validation in test runtimes.
    advanced: { disableOriginCheck: false, database: { generateId: () => crypto.randomUUID() } },
  });
}
