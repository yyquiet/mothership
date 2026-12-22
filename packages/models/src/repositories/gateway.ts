import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { extensionBudget, gatewayAccount, gatewayAudit, gatewayCredential, gatewayModel, gatewaySettings } from "../../db/schema";
import { grantedTo, grantedToExtension, grantScope, readGrants, replaceGrants, revokeExtensionModels, type GrantScope } from "@mothership/authorization/acl";
import { activePlatformPermission, assertGrantUsers } from "@mothership/identity";
import type { GatewayDirectory, GatewayManagement } from "../gateway-types";
import { GatewayError } from "../gateway-types";

export type ModelRecord = typeof gatewayModel.$inferSelect;
export type ModelRow = ModelRecord & GrantScope;
export type AccountRow = typeof gatewayAccount.$inferSelect;
export type CredentialRow = typeof gatewayCredential.$inferSelect;

/** All reads and writes are limited to tables owned by the models package. */
function createGatewayDataRepository(db: PostgresJsDatabase, extensionAudit?: GatewayManagement["extensionAudit"]) {
  async function withGrants(rows: ModelRecord[]): Promise<ModelRow[]> {
    const grants = await readGrants(db, "model", rows.map(row => row.id));
    return rows.map(row => ({ ...row, ...(grants.get(row.id) ?? grantScope()) }));
  }
  async function saveGrants(id: string, scope: GrantScope) {
    await assertGrantUsers(db, scope.userIds);
    await replaceGrants(db, "model", id, scope);
  }
  return {
    // 授权写入先锁安装再读模型修订，与卸载清理使用相同顺序。
    async extensions(directory: GatewayManagement["extensions"], ids: string[]) {
      return ids.length && directory ? directory(db, ids) : [];
    },
    extensionEvent: extensionAudit?.bind(null, db),
    // 目录刷新只读：不初始化账本、不加行锁、不读取模型密钥。
    async extensionState(installationId: string) {
      const [budget] = await db.select().from(extensionBudget).where(eq(extensionBudget.installationId, installationId));
      const models = await db.select({ enabled: gatewayModel.enabled,
        active: sql<boolean>`${gatewayModel.activeConfig} is not null` }).from(gatewayModel)
        .where(and(isNull(gatewayModel.deletedAt), grantedToExtension(gatewayModel.id, installationId)));
      return { budget, models };
    },
    async budgetFor(installationId: string, periodStart: string) {
      await db.insert(extensionBudget).values({ installationId, periodStart: new Date(periodStart) }).onConflictDoNothing();
      return (await db.select().from(extensionBudget).where(eq(extensionBudget.installationId, installationId)).for("update"))[0]!;
    },
    async updateBudget(id: string, patch: Partial<typeof extensionBudget.$inferInsert>) {
      return (await db.update(extensionBudget).set(patch).where(eq(extensionBudget.id, id)).returning())[0]!;
    },
    async uninstallExtension(db: PostgresJsDatabase, installationId: string, actorId: string) {
      const ids = await revokeExtensionModels(db, installationId);
      for (const modelId of ids) await extensionAudit?.(db, installationId, actorId, { action: "revoke", modelId });
      const [previous] = await db.select({ budget: extensionBudget.budget }).from(extensionBudget).where(eq(extensionBudget.installationId, installationId));
      if (previous) await extensionAudit?.(db, installationId, actorId, { action: "budget", previous: Number(previous.budget), budget: 0, paused: false });
      if (ids.length) await db.update(gatewayModel).set({ grantRevision: sql`${gatewayModel.grantRevision} + 1`, updatedAt: new Date() })
        .where(inArray(gatewayModel.id, ids));
      const budgets = await db.update(extensionBudget).set({ budget: "0", paused: false,
        revision: sql`${extensionBudget.revision} + 1` })
        .where(eq(extensionBudget.installationId, installationId)).returning({ id: extensionBudget.id });
      if (ids.length || budgets.length) await db.insert(gatewayAudit).values({ actorId, operation: "extension.uninstall",
        targetIds: [installationId], details: { modelIds: ids } });
    },
    async authorize(userId: string, actions: string[]) {
      for (const action of actions) {
        if (!await activePlatformPermission(db, userId, action)) throw new GatewayError(403, "MODEL_ACCESS_DENIED");
      }
    },
    activeMember: (directory: GatewayDirectory, scope: { organizationId: string; memberId: string }) => directory.member(scope, db),
    async models(includeDeleted = false) {
      return withGrants(await db.select().from(gatewayModel)
        .where(includeDeleted ? undefined : isNull(gatewayModel.deletedAt)).orderBy(gatewayModel.createdAt));
    },
    /** Apply the same SQL decision to the DSH catalog and the upstream virtual key. */
    allowedModels(organizationId: string, userId?: string, id?: string) {
      return db.select().from(gatewayModel).where(and(isNull(gatewayModel.deletedAt), eq(gatewayModel.enabled, true),
        sql`${gatewayModel.activeConfig} is not null`, grantedTo("model", gatewayModel.id, organizationId, userId),
        id === undefined ? undefined : eq(gatewayModel.id, id)))
        .orderBy(gatewayModel.createdAt);
    },
    async model(id: string, options?: { forUpdate: boolean }) {
      const query = db.select().from(gatewayModel).where(eq(gatewayModel.id, id));
      const rows = await (options?.forUpdate ? query.for("update") : query);
      return (await withGrants(rows))[0] ?? null;
    },
    async addModel(input: typeof gatewayModel.$inferInsert, scope: GrantScope) {
      const [row] = await db.insert(gatewayModel).values(input).onConflictDoNothing().returning();
      if (!row) throw new GatewayError(409, "MODEL_ALIAS_CONFLICT");
      await saveGrants(row.id, scope);
      return { ...row, ...scope };
    },
    async updateModel(id: string, patch: Partial<typeof gatewayModel.$inferInsert>, scope?: GrantScope) {
      const [row] = await db.update(gatewayModel).set({ ...patch, updatedAt: new Date() }).where(eq(gatewayModel.id, id)).returning();
      if (!row) throw new GatewayError(404, "MODEL_NOT_FOUND");
      if (scope) await saveGrants(id, scope);
      return (await withGrants([row]))[0]!;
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
export function createGatewayRepository(db: PostgresJsDatabase, extensionAudit?: GatewayManagement["extensionAudit"]): GatewayRepository {
  return { ...createGatewayDataRepository(db, extensionAudit),
    async locked<T>(keys: string[], run: (repository: GatewayRepository) => Promise<T>): Promise<T> {
      return db.transaction(async tx => {
        for (const key of [...new Set(keys)].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'mothership.models:' + key}, 0))`);
        return run(createGatewayRepository(tx, extensionAudit));
      });
    },
  };
}
