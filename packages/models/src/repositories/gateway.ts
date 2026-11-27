import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { gatewayAccount, gatewayAudit, gatewayCredential, gatewayModel, gatewaySettings } from "../../db/schema";
import { GatewayError } from "../gateway-types";

export type ModelRow = typeof gatewayModel.$inferSelect;
export type AccountRow = typeof gatewayAccount.$inferSelect;
export type CredentialRow = typeof gatewayCredential.$inferSelect;

/** All reads and writes are limited to tables owned by the models package. */
function createGatewayDataRepository(db: PostgresJsDatabase) {
  return {
    models: (includeDeleted = false) => db.select().from(gatewayModel).where(includeDeleted ? undefined : isNull(gatewayModel.deletedAt)).orderBy(gatewayModel.createdAt),
    async model(id: string): Promise<ModelRow | null> { return (await db.select().from(gatewayModel).where(eq(gatewayModel.id, id)))[0] ?? null; },
    async byAlias(alias: string): Promise<ModelRow | null> { return (await db.select().from(gatewayModel).where(and(eq(gatewayModel.alias, alias), isNull(gatewayModel.deletedAt))))[0] ?? null; },
    async addModel(input: typeof gatewayModel.$inferInsert) {
      const [row] = await db.insert(gatewayModel).values(input).onConflictDoNothing().returning();
      if (!row) throw new GatewayError(409, "网关标识已存在。");
      return row;
    },
    async updateModel(id: string, patch: Partial<typeof gatewayModel.$inferInsert>) {
      const [row] = await db.update(gatewayModel).set({ ...patch, updatedAt: new Date() }).where(eq(gatewayModel.id, id)).returning();
      if (!row) throw new GatewayError(404, "模型不存在。");
      return row;
    },
    async settings() {
      await db.insert(gatewaySettings).values({ key: "default" }).onConflictDoNothing();
      return (await db.select().from(gatewaySettings).where(eq(gatewaySettings.key, "default")))[0]!;
    },
    async setDefaultBudget(value: number) {
      return (await db.update(gatewaySettings).set({ defaultBudget: String(value) }).where(eq(gatewaySettings.key, "default")).returning())[0]!;
    },
    async ensureAccount(accountId: string, periodStart: string) {
      await db.insert(gatewayAccount).values({ accountId, periodStart: new Date(periodStart) }).onConflictDoNothing();
      return (await db.select().from(gatewayAccount).where(eq(gatewayAccount.accountId, accountId)))[0]!;
    },
    accounts: () => db.select().from(gatewayAccount),
    async account(id: string): Promise<AccountRow | null> { return (await db.select().from(gatewayAccount).where(eq(gatewayAccount.id, id)))[0] ?? null; },
    async accountsByIds(ids: string[]) { return ids.length ? db.select().from(gatewayAccount).where(inArray(gatewayAccount.id, ids)) : []; },
    async updateAccount(id: string, patch: Partial<typeof gatewayAccount.$inferInsert>) {
      return (await db.update(gatewayAccount).set({ ...patch, updatedAt: new Date() }).where(eq(gatewayAccount.id, id)).returning())[0]!;
    },
    async addCredential(input: typeof gatewayCredential.$inferInsert) {
      return (await db.insert(gatewayCredential).values(input).returning())[0]!;
    },
    async credential(hash: string): Promise<CredentialRow | null> { return (await db.select().from(gatewayCredential).where(eq(gatewayCredential.tokenHash, hash)))[0] ?? null; },
    async credentials(accountId?: string) { return db.select().from(gatewayCredential).where(accountId ? eq(gatewayCredential.accountId, accountId) : undefined); },
    async workspaceCredential(memberId: string, generation: string, workspaceRef: string): Promise<CredentialRow | null> {
      return (await db.select().from(gatewayCredential).where(and(eq(gatewayCredential.memberId, memberId),
        eq(gatewayCredential.generation, generation), eq(gatewayCredential.workspaceRef, workspaceRef))))[0] ?? null;
    },
    async updateCredential(id: string, patch: Partial<typeof gatewayCredential.$inferInsert>) {
      return (await db.update(gatewayCredential).set(patch).where(eq(gatewayCredential.id, id)).returning())[0]!;
    },
    removeCredential: (id: string) => db.delete(gatewayCredential).where(eq(gatewayCredential.id, id)),
    audit: (actorId: string, operation: string, targetIds: string[], details: unknown) =>
      db.insert(gatewayAudit).values({ actorId, operation, targetIds, details }),
  };
}

type GatewayRepository = ReturnType<typeof createGatewayDataRepository> & {
  locked<T>(keys: string[], run: (repository: GatewayRepository) => Promise<T>): Promise<T>;
};

/** Composes persistence with ordered database locks shared by account and model transitions. */
export function createGatewayRepository(db: PostgresJsDatabase): GatewayRepository {
  return { ...createGatewayDataRepository(db),
    async locked<T>(keys: string[], run: (repository: GatewayRepository) => Promise<T>): Promise<T> {
      return db.transaction(async tx => {
        for (const key of [...new Set(keys)].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'mothership.models:' + key}, 0))`);
        return run(createGatewayRepository(tx));
      });
    },
  };
}
