import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organization } from "@mothership/identity/db";
import type { GatewayModelConfig, ModelTestResult } from "../contracts";

/** Platform model candidates never overwrite the last enabled provider configuration. */
export const gatewayModel = pgTable("gateway_models", {
  id: uuid().primaryKey().defaultRandom(), name: text().notNull(), alias: text().notNull(),
  config: jsonb().$type<GatewayModelConfig>().notNull(), apiKey: text("api_key_ciphertext").notNull(),
  activeConfig: jsonb("active_config").$type<GatewayModelConfig>(), activeApiKey: text("active_api_key_ciphertext"),
  revision: integer().notNull().default(1), activeRevision: integer("active_revision"), testedRevision: integer("tested_revision"),
  enabled: boolean().notNull().default(false), grantRevision: integer("grant_revision").notNull().default(1),
  testResult: jsonb("test_result").$type<ModelTestResult>(), lastError: text("last_error"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }), deletionPending: boolean("deletion_pending").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("gateway_models_active_alias_unique").on(table.alias).where(sql`${table.deletedAt} is null`)]);

/** A baseline restores allowance without deleting or resetting LiteLLM's lifetime spend. */
export const gatewayAccount = pgTable("gateway_accounts", {
  id: uuid().primaryKey().defaultRandom(), accountId: text("account_id").notNull().unique(),
  budget: numeric({ precision: 20, scale: 8 }), paused: boolean().notNull().default(false),
  spendBaseline: numeric("spend_baseline", { precision: 20, scale: 8 }).notNull().default("0"),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  resetCount: integer("reset_count").notNull().default(0), resetAt: timestamp("reset_at", { withTimezone: true }),
  syncError: text("sync_error"), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 扩展不继承个人默认额度，不参与个人批量调整或凭据轮换。 */
export const extensionBudget = pgTable("gateway_extension_budgets", {
  id: uuid().primaryKey().defaultRandom(),
  installationId: uuid("installation_id").notNull().unique(),
  budget: numeric({ precision: 20, scale: 8 }).notNull().default("0"),
  paused: boolean().notNull().default(false),
  revision: integer().notNull().default(1),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  spendBaseline: numeric("spend_baseline", { precision: 20, scale: 8 }).notNull().default("0"),
});

/** Keys are recoverable only by the trusted runtime and remain bound to one workspace generation. */
export const gatewayCredential = pgTable("gateway_credentials", {
  id: uuid().primaryKey().defaultRandom(), accountId: text("account_id").notNull(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id),
  memberId: uuid("member_id").notNull(), generation: uuid().notNull(), workspaceRef: text("workspace_ref").notNull(),
  tokenHash: text("token_hash").notNull().unique(), encryptedKey: text("encrypted_key").notNull(),
  allowedModels: jsonb("allowed_models").$type<string[]>().notNull(), blocked: boolean().notNull().default(false),
  revoked: boolean().notNull().default(false),
  syncPending: boolean("sync_pending").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [unique().on(table.memberId, table.generation, table.workspaceRef)]);

/** One system-wide default, independent of organization selection. */
export const gatewaySettings = pgTable("gateway_settings", {
  id: uuid().primaryKey().defaultRandom(), key: text().notNull().unique().default("default"),
  defaultBudget: numeric("default_budget", { precision: 20, scale: 8 }).notNull().default("0"),
});

/** Administrative allowance changes are auditable without storing provider secrets. */
export const gatewayAudit = pgTable("gateway_audit", {
  id: uuid().primaryKey().defaultRandom(), actorId: text("actor_id").notNull(), operation: text().notNull(),
  targetIds: jsonb("target_ids").$type<string[]>().notNull(), details: jsonb().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
