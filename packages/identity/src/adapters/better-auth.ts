import { accountSessionLimit } from "../../limits";
import { betterAuth } from "better-auth";
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import { multiSession } from "better-auth/plugins";
import { deleteSessionCookie } from "better-auth/cookies";
import { createDeviceSessionHooks } from "./device-session-hooks";
import { createOidcPlugins } from "./oidc";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { account, session, user, verification, oauthApplication, oauthAccessToken, oauthConsent, jwks } from "../../db/schema";
import type { IdentityDependencies } from "../types";

/** Builds Better Auth against the regular database or an invitation's transaction. */
export function createAuthFactory({ baseURL, secret, oidc }: Omit<IdentityDependencies, "db">) {
  const oidcPlugins = oidc ? createOidcPlugins(baseURL, oidc) : [];
  return (connection: PostgresJsDatabase) => betterAuth({
    baseURL, secret, emailAndPassword: { enabled: true }, rateLimit: { enabled: true },
    // Better Auth may log emails and query arguments. Keep only fixed diagnostic events.
    logger: { log(level) {
      if (level === "error") console.error(JSON.stringify({ event: "BETTER_AUTH_ERROR" }));
      if (level === "warn") console.warn(JSON.stringify({ event: "BETTER_AUTH_WARNING" }));
    } },
    // Otherwise better-call also prints uncaught exceptions directly to stderr.
    // Its router still serializes native APIError responses (including credential failures).
    onAPIError: { throw: true },
    database: drizzleAdapter(connection, { provider: "pg", schema: { user, session, account, verification,
      ...(oidc ? { oauthApplication, oauthAccessToken, oauthConsent, jwks } : {}) } }),
    databaseHooks: { session: { create: { before: async (value) => {
      const [owner] = await connection.select({ active: user.active }).from(user).where(eq(user.id, value.userId));
      if (!owner?.active) throw new APIError("UNAUTHORIZED", {
        code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password",
      });
    } } } },
    plugins: [...oidcPlugins, multiSession({ maximumSessions: accountSessionLimit }), {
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
