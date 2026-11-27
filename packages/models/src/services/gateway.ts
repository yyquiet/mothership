import { createPublications, type PublicationDependencies, type ResourceScope } from "@mothership/publications";
import type { ModelDefinition } from "../definition";
import { createLiteLlmClient, type LiteLlmClient } from "../adapters/gateway";
import { GatewayError, type GatewayManagement } from "../gateway-types";
import { createGatewayRepository, type ModelRow } from "../repositories/gateway";
import { createGatewayCatalog, grantedModel } from "./catalog";
import { modelSecrets, syncMessage } from "./gateway-utils";
import { createGatewayQuotas } from "./quotas";
import { createGatewayRuntime } from "./runtime";
import { createGatewayUsage } from "./usage";
import type { ModelGateway } from "../definition";

/** Resolves a platform model through the existing publication interface without duplicating its ownership. */
function asPublication(row: ModelRow, organizationId: string) {
  const definition: ModelDefinition = { alias: row.alias, contextWindow: row.activeConfig!.contextWindow };
  return { resource: { id: row.id, organizationId, kind: "model" as const, key: row.alias, name: row.name, audience: null, updatedAt: row.updatedAt },
    version: { id: row.id, resourceId: row.id, number: row.activeRevision ?? 1, definition, publishedAt: row.updatedAt, withdrawnAt: null } };
}

/** Assembles the managed catalog and keeps legacy pinned versions readable through explicit alias mapping. */
export function createManagedModelService(deps: PublicationDependencies & { gateway: ModelGateway | null; management: GatewayManagement }) {
  const { identity, management } = deps, repository = createGatewayRepository(deps.db), secrets = modelSecrets(management.secret);
  const unavailable = async (): Promise<never> => { throw new GatewayError(503, "尚未配置 LiteLLM 服务，请联系部署管理员。"); };
  const client: LiteLlmClient = deps.gateway ? createLiteLlmClient(deps.gateway) : {
    upsertModel: unavailable, deleteModel: unavailable, testModel: unavailable, setUser: unavailable, userSpend: unavailable,
    createKey: unavailable, updateKey: unavailable, deleteKey: unavailable, usage: unavailable, complete: unavailable,
  };
  const legacy = createPublications<ModelDefinition>({ ...deps, kind: "model" });
  const lookup = async (organizationId: string, id: string, scope?: ResourceScope) => {
    if (scope && !await identity.activeMember(scope.organizationId, scope.memberId)) return null;
    const row = await repository.model(id);
    if (row) return grantedModel(row, organizationId) ? { item: asPublication(row, organizationId), model: row } : null;
    const item = scope ? await legacy.visible(scope, id) : await legacy.published(organizationId, id);
    if (!item) return null;
    const mapped = await repository.byAlias(item.version.definition.alias);
    return mapped && grantedModel(mapped, organizationId) ? { item, model: mapped } : null;
  };
  let runtime: ReturnType<typeof createGatewayRuntime>;
  const quotas = createGatewayQuotas(repository, client, management.directory, accountId => runtime.refresh(accountId));
  runtime = createGatewayRuntime(repository, client, management, secrets, quotas, async (scope, id) => {
    const found = await lookup(scope.organizationId, id, scope);
    return found ? { model: found.model, key: found.item.resource.key } : null;
  });
  const catalog = createGatewayCatalog(repository, client, management.directory, secrets, () => runtime.refresh(), actor =>
    quotas.withAccount(actor.userId, async context => {
      if (context.row.paused) throw new GatewayError(403, "当前账号的模型访问已暂停，请先在个人配额中恢复访问。");
      if (context.budget <= 0) throw new GatewayError(403, "当前账号月预算为 0，请先在个人配额中设置预算，再测试模型连接。");
      if (context.used >= context.budget) throw new GatewayError(429, "当前账号预算已用完，请先调整预算或重置额度，再测试模型连接。");
    }));
  const usage = createGatewayUsage(repository, client, management.directory);
  return {
    catalog, quotas, usage, runtime,
    configured: !!deps.gateway,
    async current(scope: ResourceScope) {
      if (!await identity.activeMember(scope.organizationId, scope.memberId)) return [];
      return (await repository.models()).filter(row => grantedModel(row, scope.organizationId)).map(row => asPublication(row, scope.organizationId));
    },
    async visible(scope: ResourceScope, id: string) { return (await lookup(scope.organizationId, id, scope))?.item ?? null; },
    async published(organizationId: string, id: string) { return (await lookup(organizationId, id))?.item ?? null; },
    async listForOrganization(actor: import("@mothership/identity").Actor, organizationId: string) {
      await identity.requireOrg(actor, organizationId, true);
      const rows = (await repository.models()).filter(row => grantedModel(row, organizationId));
      const active = rows.map(row => { const item = asPublication(row, organizationId); return { ...item.resource, versions: [item.version] }; });
      const history = (await legacy.list(actor, organizationId)).filter(resource =>
        resource.versions.some(version => rows.some(row => row.alias === version.definition.alias)));
      return [...active, ...history];
    },
    async organizationCatalog(actor: import("@mothership/identity").Actor, organizationId: string) {
      await identity.requireOrg(actor, organizationId, true);
      return { configured: !!deps.gateway, assigned: (await repository.models()).filter(row => grantedModel(row, organizationId))
        .map(row => ({ id: row.id, alias: row.alias, enabled: true })), choices: [] };
    },
    /** Reconciles revocations even when the affected DSH no longer polls its manifest. */
    async reconcile() {
      const outcomes = await Promise.allSettled([runtime.refresh(), catalog.reconcileDeletions()]);
      if (outcomes[0].status === "fulfilled")
        for (const row of await repository.models()) if (row.lastError === syncMessage()) await repository.updateModel(row.id, { lastError: null });
      if (outcomes.some(result => result.status === "rejected")) throw new GatewayError(503, syncMessage());
    },
  };
}
