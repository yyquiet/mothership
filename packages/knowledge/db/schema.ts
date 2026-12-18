import { boolean, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

/** Non-content write evidence used to bind recovery to one association and observed native generation. */
export type KnowledgeOperationMarker = {
  bindingId: string;
  instanceId: string;
  knowledgeBaseId: string;
  resourceRevision: number;
  beforeStamp?: string;
  /** Null means there is no outstanding deletion. Older tasks lack this evidence. */
  deleteTarget?: "original" | "replacement" | null;
};

/** Only native identity and a conservative access barrier; no upstream configuration or document catalog. */
export const knowledgeBinding = pgTable("knowledge_bindings", {
  id: uuid().primaryKey().defaultRandom(),
  resourceId: uuid("resource_id"),
  instanceId: text("instance_id").notNull(),
  knowledgeBaseId: text("knowledge_base_id").notNull(),
  maintenance: boolean().notNull().default(false),
}, table => [unique().on(table.instanceId, table.knowledgeBaseId), unique().on(table.resourceId)]);

/** Durable write outcomes contain locators only; an ambiguous write is never automatically replayed. */
export const knowledgeOperation = pgTable("knowledge_operations", {
  id: uuid().primaryKey(),
  actorId: text("actor_id").notNull(),
  fingerprint: text().notNull(),
  kind: text().notNull(),
  resourceId: uuid("resource_id"),
  targetId: text("target_id"),
  upstreamId: text("upstream_id"),
  status: text().notNull().default("started"),
  marker: jsonb().$type<KnowledgeOperationMarker>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index().on(table.resourceId, table.status)]);
