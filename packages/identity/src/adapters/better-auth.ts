import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { multiSession } from "better-auth/plugins";
import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { createDeviceSessionHooks } from "./device-session-hooks";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { account, session, user, verification } from "../../db/schema";
import type { IdentityDependencies } from "../types";

/** Builds Better Auth against the regular database or an invitation's transaction. */
export function createAuthFactory({ baseURL, secret }: Omit<IdentityDependencies, "db">) {
  return (connection: PostgresJsDatabase) => betterAuth({
    baseURL, secret, emailAndPassword: { enabled: true }, rateLimit: { enabled: true },
    database: drizzleAdapter(connection, { provider: "pg", schema: { user, session, account, verification } }),
    plugins: [multiSession({ maximumSessions: 5 }), {
      id: "mothership-active-account",
      endpoints: { deactivateAccount: createAuthEndpoint("/multi-session/deactivate", { method: "POST", requireHeaders: true }, async ctx => {
        // Invitation registration needs a guest context while retaining other accounts and open workbenches.
        const current = await getSessionFromCtx(ctx);
        if (current) {
          const cookie = ctx.context.authCookies.sessionToken;
          await ctx.setSignedCookie(`${cookie.name}_multi-${current.session.token.toLowerCase()}`, current.session.token,
            ctx.context.secret, { ...cookie.attributes, maxAge: Math.max(0, Math.floor((current.session.expiresAt.getTime() - Date.now()) / 1000)) });
        }
        deleteSessionCookie(ctx);
        return ctx.json({ ok: true });
      }) },
    }],
    hooks: createDeviceSessionHooks(),
    // Better Auth otherwise skips origin validation in test runtimes.
    advanced: { disableOriginCheck: false, database: { generateId: () => crypto.randomUUID() } },
  });
}
