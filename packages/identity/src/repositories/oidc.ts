import { can } from "@mothership/authorization";
import { createIdentityRepository } from "./identity";
import { and, eq, gt, lt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { oauthAccessToken, oauthApplication, session, user, verification } from "../../db/schema";
import type { IdentityOidcConfig } from "../types";

export interface OidcSourceSession { userId: string; sourceSessionId: string }

/** Reads only identity-owned protocol state and checks the live authorizing session. */
export function createOidcRepository(db: PostgresJsDatabase) {
  const sourceIsActive = async ({ userId, sourceSessionId }: OidcSourceSession) => {
    const [row] = await db.select({ id: session.id }).from(session)
      .innerJoin(user, and(eq(user.id, session.userId), eq(user.active, true)))
      .where(and(eq(session.id, sourceSessionId), eq(session.userId, userId), gt(session.expiresAt, new Date())));
    return !!row && can(await createIdentityRepository(db).platform(userId), "knowledge.native");
  };
  return {
    sourceIsActive,
    async ensureClient(config: IdentityOidcConfig) {
      // The static client is resolved from configuration. This row supplies metadata/FKs, never a secret.
      const values = { name: "WeKnora", clientId: config.clientId, clientSecret: null, redirectUrls: config.redirectURI, type: "web", disabled: false };
      await db.insert(oauthApplication).values({ id: crypto.randomUUID(), ...values })
        .onConflictDoUpdate({ target: oauthApplication.clientId, set: { ...values, updatedAt: new Date() } });
      await db.delete(oauthAccessToken).where(lt(oauthAccessToken.accessTokenExpiresAt, new Date()));
    },
    async bindCode(code: string, source: OidcSourceSession) {
      const [row] = await db.select().from(verification).where(and(eq(verification.identifier, code), gt(verification.expiresAt, new Date())));
      if (!row) return false;
      const value = JSON.parse(row.value) as Record<string, unknown>;
      if (value.userId !== source.userId) return false;
      await db.update(verification).set({ value: JSON.stringify({ ...value, sourceSessionId: source.sourceSessionId }) }).where(eq(verification.id, row.id));
      return true;
    },
    async codeSource(code: string, clientId: string): Promise<OidcSourceSession | null> {
      const [row] = await db.select().from(verification).where(and(eq(verification.identifier, code), gt(verification.expiresAt, new Date())));
      if (!row) return null;
      try {
        const value = JSON.parse(row.value) as Record<string, unknown>;
        return value.clientId === clientId && typeof value.userId === "string" && typeof value.sourceSessionId === "string"
          ? { userId: value.userId, sourceSessionId: value.sourceSessionId } : null;
      } catch { return null; }
    },
    async bindAccessToken(accessToken: string, source: OidcSourceSession) {
      const rows = await db.update(oauthAccessToken).set({ sourceSessionId: source.sourceSessionId })
        .where(and(eq(oauthAccessToken.accessToken, accessToken), eq(oauthAccessToken.userId, source.userId))).returning({ id: oauthAccessToken.id });
      return rows.length === 1;
    },
    async accessSource(accessToken: string, clientId: string): Promise<OidcSourceSession | null> {
      const [row] = await db.select().from(oauthAccessToken).where(and(eq(oauthAccessToken.accessToken, accessToken), eq(oauthAccessToken.clientId, clientId), gt(oauthAccessToken.accessTokenExpiresAt, new Date())));
      return row?.sourceSessionId && row.userId ? { userId: row.userId, sourceSessionId: row.sourceSessionId } : null;
    },
  };
}
