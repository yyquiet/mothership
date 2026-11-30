import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { multiSession } from "better-auth/plugins";
import { createDeviceSessionHooks } from "./device-session-hooks";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { account, session, user, verification } from "../../db/schema";
import type { IdentityDependencies } from "../types";

/** Builds Better Auth against the regular database or an invitation's transaction. */
export function createAuthFactory({ baseURL, secret }: Omit<IdentityDependencies, "db">) {
  return (connection: PostgresJsDatabase) => betterAuth({
    baseURL, secret, emailAndPassword: { enabled: true }, rateLimit: { enabled: true },
    database: drizzleAdapter(connection, { provider: "pg", schema: { user, session, account, verification } }),
    plugins: [multiSession({ maximumSessions: 5 })],
    hooks: createDeviceSessionHooks(),
    // Better Auth otherwise skips origin validation in test runtimes.
    advanced: { disableOriginCheck: false, database: { generateId: () => crypto.randomUUID() } },
  });
}
