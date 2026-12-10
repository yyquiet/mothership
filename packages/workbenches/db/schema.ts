import { sql } from "drizzle-orm";
import { check, customType, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { member, organization } from "@mothership/identity/db";
import type { PairingPurpose, TargetOS } from "../contracts";

const bytes = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const time = (name: string) => timestamp(name, { withTimezone: true });
const now = (name: string) => time(name).defaultNow().notNull();
const system = (name: string) => text(name).$type<TargetOS>();
const systems = sql`('windows','macos','linux')`;

/** Stable member-owned enrollment. Device identity can be rotated in place. */
export const localWorkbenches = pgTable("local_workbenches", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id, { onDelete: "restrict" }),
  memberId: uuid("member_id").notNull().references(() => member.id, { onDelete: "restrict" }),
  membershipGeneration: uuid("membership_generation").notNull(),
  createKey: uuid("create_key").notNull(),
  createRequestHash: bytes("create_request_hash").notNull(),
  name: text("name").notNull(),
  targetOS: system("target_os").notNull(),
  bindingGeneration: integer("binding_generation").notNull().default(0),
  credentialEpoch: uuid("credential_epoch").notNull().defaultRandom(),
  devicePublicKey: bytes("device_public_key"),
  boundOS: system("bound_os"),
  lastSeenAt: time("last_seen_at"),
  revokedAt: time("revoked_at"),
  createdAt: now("created_at"),
  updatedAt: now("updated_at"),
}, t => [
  unique("local_workbenches_creation_key").on(t.organizationId, t.memberId, t.membershipGeneration, t.createKey),
  index("local_workbenches_owner_list").on(t.organizationId, t.memberId, t.membershipGeneration, t.createdAt, t.id).where(sql`${t.revokedAt} is null`),
  check("local_workbenches_name", sql`${t.name} = btrim(${t.name}) and char_length(${t.name}) between 1 and 60`),
  check("local_workbenches_os", sql`${t.targetOS} in ${systems} and ${t.boundOS} in ${systems}`),
  check("local_workbenches_create_hash", sql`octet_length(${t.createRequestHash}) = 32`),
  check("local_workbenches_ed25519", sql`${t.devicePublicKey} is null or (octet_length(${t.devicePublicKey}) = 44 and substring(${t.devicePublicKey} from 1 for 12) = decode('302a300506032b6570032100','hex'))`),
  check("local_workbenches_binding_state", sql`(${t.revokedAt} is null and ${t.bindingGeneration} = 0 and ${t.devicePublicKey} is null and ${t.boundOS} is null and ${t.lastSeenAt} is null)
    or (${t.revokedAt} is null and ${t.bindingGeneration} > 0 and ${t.devicePublicKey} is not null and ${t.boundOS} is not null)
    or (${t.revokedAt} is not null and ${t.bindingGeneration} > 0 and ${t.devicePublicKey} is null and ${t.boundOS} is null)`),
]);

/** Single-use enrollment challenges and immutable redemption receipts. */
export const localPairings = pgTable("local_workbench_pairings", {
  id: uuid("id").primaryKey().defaultRandom(),
  workbenchId: uuid("workbench_id").notNull().references(() => localWorkbenches.id, { onDelete: "cascade" }),
  issueKey: uuid("issue_key"),
  purpose: text("purpose").$type<PairingPurpose>().notNull(),
  targetOS: system("target_os").notNull(),
  expectedGeneration: integer("expected_generation").notNull(),
  codeHash: bytes("code_hash").notNull().unique(),
  issuedAt: now("issued_at"),
  expiresAt: time("expires_at").notNull(),
  supersededAt: time("superseded_at"),
  redeemedAt: time("redeemed_at"),
  redemptionId: uuid("redemption_id"),
  keyFingerprint: bytes("key_fingerprint"),
}, t => {
  const open = sql`${t.redeemedAt} is null and ${t.supersededAt} is null`;
  return [
    unique("local_pairings_issue_key").on(t.workbenchId, t.issueKey),
    unique("local_pairings_redemption_key").on(t.workbenchId, t.redemptionId),
    uniqueIndex("local_pairings_creation").on(t.workbenchId).where(sql`${t.issueKey} is null`),
    uniqueIndex("local_pairings_open").on(t.workbenchId, t.purpose).where(open),
    index("local_pairings_deadlines").on(t.expiresAt).where(open),
    check("local_pairings_hashes", sql`octet_length(${t.codeHash}) = 32 and octet_length(${t.keyFingerprint}) = 32`),
    check("local_pairings_os", sql`${t.targetOS} in ${systems}`),
    check("local_pairings_generation", sql`(${t.purpose} = 'initial' and ${t.expectedGeneration} = 0) or (${t.purpose} = 'rebind' and ${t.expectedGeneration} > 0 and ${t.issueKey} is not null)`),
    check("local_pairings_clock", sql`${t.expiresAt} > ${t.issuedAt} and ${t.supersededAt} >= ${t.issuedAt}
      and (${t.redeemedAt} is null or (${t.redeemedAt} >= ${t.issuedAt} and ${t.redeemedAt} < ${t.expiresAt} and ${t.supersededAt} is null))`),
    check("local_pairings_redemption", sql`(${t.redeemedAt} is null and ${t.redemptionId} is null and ${t.keyFingerprint} is null)
      or (${t.redeemedAt} is not null and ${t.redemptionId} is not null and ${t.keyFingerprint} is not null)`),
  ];
});

/** Browser host label and plugin instance identifier for one device binding. */
export const localOrigins = pgTable("local_workbench_origins", {
  id: uuid("id").primaryKey().defaultRandom(),
  workbenchId: uuid("workbench_id").references(() => localWorkbenches.id, { onDelete: "set null" }),
  bindingGeneration: integer("binding_generation").notNull(),
  hostLabel: text("host_label").generatedAlwaysAs(sql`'l-' || id::text`).unique(),
  createdAt: now("created_at"),
  retiredAt: time("retired_at"),
}, t => [
  unique("local_origins_generation").on(t.workbenchId, t.bindingGeneration),
  uniqueIndex("local_origins_live").on(t.workbenchId).where(sql`${t.retiredAt} is null`),
  check("local_origins_lifecycle", sql`${t.bindingGeneration} > 0 and (${t.workbenchId} is not null or ${t.retiredAt} is not null)
    and ${t.retiredAt} >= ${t.createdAt}`),
]);

/** Durable restart requests keyed by the member's idempotency key. */
export const localOperations = pgTable("local_workbench_operations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workbenchId: uuid("workbench_id").notNull().references(() => localWorkbenches.id, { onDelete: "cascade" }),
  requestKey: uuid("request_key").notNull(),
  kind: text("kind").$type<"restart">().notNull().default("restart"),
  bindingGeneration: integer("binding_generation").notNull(),
  connectionId: uuid("connection_id").notNull(),
  status: text("status").$type<"queued" | "dispatched" | "succeeded" | "failed" | "expired">().notNull().default("queued"),
  errorCode: text("error_code"),
  createdAt: now("created_at"),
  expiresAt: time("expires_at").notNull(),
  dispatchedAt: time("dispatched_at"),
  finishedAt: time("finished_at"),
}, t => {
  const active = sql`${t.status} in ('queued','dispatched')`;
  return [
    unique("local_ops_request_key").on(t.workbenchId, t.requestKey),
    foreignKey({ name: "local_ops_origin", columns: [t.workbenchId, t.bindingGeneration], foreignColumns: [localOrigins.workbenchId, localOrigins.bindingGeneration] }).onDelete("restrict"),
    uniqueIndex("local_ops_active").on(t.workbenchId).where(active),
    index("local_ops_deadlines").on(t.expiresAt).where(active),
    check("local_ops_definition", sql`${t.kind} = 'restart' and ${t.bindingGeneration} > 0 and ${t.expiresAt} > ${t.createdAt}
      and ${t.dispatchedAt} >= ${t.createdAt} and ${t.finishedAt} >= coalesce(${t.dispatchedAt},${t.createdAt})`),
    check("local_ops_status", sql`(${t.status} = 'queued' and ${t.dispatchedAt} is null and ${t.finishedAt} is null and ${t.errorCode} is null)
      or (${t.status} = 'dispatched' and ${t.dispatchedAt} is not null and ${t.finishedAt} is null and ${t.errorCode} is null)
      or (${t.status} = 'succeeded' and ${t.dispatchedAt} is not null and ${t.finishedAt} is not null and ${t.errorCode} is null)
      or (${t.status} in ('failed','expired') and ${t.finishedAt} is not null and ${t.errorCode} is not null)`),
  ];
});
