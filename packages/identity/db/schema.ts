import { sql } from "drizzle-orm";
import { boolean, check, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

export const user = pgTable("users", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  active: boolean().notNull().default(true),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
export const session = pgTable("sessions", {
  id: text().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  token: text().unique().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
export const account = pgTable("accounts", {
  id: text().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text(),
  password: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
export const verification = pgTable("verifications", {
  id: text().primaryKey(), identifier: text().notNull(), value: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(), updatedAt: updatedAt(),
});
export const organization = pgTable("organizations", {
  id: uuid().primaryKey().defaultRandom(), name: text().notNull(), active: boolean().notNull().default(true),
  createdAt: createdAt(),
});
export const member = pgTable("members", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id),
  userId: text("user_id").notNull().references(() => user.id),
  active: boolean().notNull().default(true), createdAt: createdAt(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  generation: uuid().notNull().defaultRandom(),
}, (table) => [unique().on(table.organizationId, table.userId)]);
export const invitation = pgTable("invitations", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").references(() => organization.id),
  email: text().notNull(), role: text(),
  inviterId: text("inviter_id").references(() => user.id, { onDelete: "set null" }),
  requiresRegistration: boolean("requires_registration"),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (table) => [check("invitations_organization_role_check", sql`
  (${table.organizationId} is null and ${table.role} is null) or
  (${table.organizationId} is not null and ${table.role} is not null)
`)]);

/** Better Auth client metadata. The configured client secret remains in server configuration. */
export const oauthApplication = pgTable("identity_oidc_applications", {
  id: text().primaryKey(), name: text().notNull(), icon: text(), metadata: text(),
  clientId: text("client_id").unique().notNull(), clientSecret: text("client_secret"),
  redirectUrls: text("redirect_urls").notNull(), type: text().notNull(), disabled: boolean().default(false),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  createdAt: createdAt(), updatedAt: updatedAt(),
});

/** Short-lived OIDC protocol state, bound to the exact session that authorized it. */
export const oauthAccessToken = pgTable("identity_oidc_access_tokens", {
  id: text().primaryKey(), accessToken: text("access_token").unique().notNull(), refreshToken: text("refresh_token").unique().notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }).notNull(),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }).notNull(),
  clientId: text("client_id").notNull().references(() => oauthApplication.clientId, { onDelete: "cascade" }),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  sourceSessionId: text("source_session_id").references(() => session.id, { onDelete: "cascade" }),
  scopes: text().notNull(), createdAt: createdAt(), updatedAt: updatedAt(),
});

/** Required by the standard provider; the trusted client skips interactive consent. */
export const oauthConsent = pgTable("identity_oidc_consents", {
  id: text().primaryKey(),
  clientId: text("client_id").notNull().references(() => oauthApplication.clientId, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  scopes: text().notNull(), consentGiven: boolean("consent_given").notNull(), createdAt: createdAt(), updatedAt: updatedAt(),
});

/** Provider signing keys; Better Auth encrypts private keys with the identity secret. */
export const jwks = pgTable("identity_oidc_jwks", {
  id: text().primaryKey(), publicKey: text("public_key").notNull(), privateKey: text("private_key").notNull(),
  createdAt: createdAt(), expiresAt: timestamp("expires_at", { withTimezone: true }),
});

/** Confirmed external mappings stay with identity. Authorization only sees validated membership projections. */
export const enterpriseDirectory = pgTable("identity_enterprise_directories", {
  id: uuid().primaryKey().defaultRandom(),
  sourceId: uuid("source_id").notNull().unique(),
  snapshot: jsonb().notNull(),
  importedBy: text("imported_by").notNull(),
});
