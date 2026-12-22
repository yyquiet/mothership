import { can } from "@mothership/authorization";
import { createHash } from "node:crypto";
import type { PublicationDependencies, ResourceScope } from "@mothership/publications";
import type { ModelDefinition, ModelGateway } from "../definition";
import { createLiteLlmClient, type LiteLlmClient } from "../adapters/gateway";
import { GatewayError, type GatewayManagement } from "../gateway-types";
import { createGatewayRepository, type ModelRecord } from "../repositories/gateway";
import { createGatewayCatalog } from "./catalog";
import { modelSecrets, syncMessage } from "./gateway-utils";
import { createGatewayQuotas } from "./quotas";
import { createGatewayRuntime } from "./runtime";
import { createGatewayUsage } from "./usage";
import { createPersonalModelUsage } from "./personal";
import { createExtensionModels } from "./extensions";
import type { WorkspaceModel } from "../../contracts";

/** Resolves a platform model through the existing publication interface without duplicating its ownership. */
function asPublication(row: ModelRecord, organizationId: string) {
  const definition: ModelDefinition = { alias: row.alias, contextWindow: row.activeConfig!.contextWindow,
    supportsImages: row.activeConfig!.supportsImages };
  return { resource: { id: row.id, organizationId, kind: "model" as const, key: row.alias, name: row.name, updatedAt: row.updatedAt },
    version: { id: row.id, resourceId: row.id, number: row.activeRevision ?? 1, definition, publishedAt: row.updatedAt, withdrawnAt: null } };
}

/** Derives a version 8 UUID for this viewing revision without changing the model's runtime ID. */
function workspaceVersionId(id: string, revision: number) {
  const digest = createHash("sha256").update(`mothership.workspace-model.v1\0${id}\0${revision}`).digest();
  digest[6] = (digest[6]! & 0x0f) | 0x80;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Resolves pinned models by gateway ID under the same grants as the workspace catalog. */
export function createManagedModelService(deps: PublicationDependencies & { gateway: ModelGateway | null; management: GatewayManagement }) {
  const { identity, management } = deps, repository = createGatewayRepository(deps.db, management.extensionAudit), secrets = modelSecrets(management.secret);
  const unavailable = async (): Promise<never> => { throw new GatewayError(503, "MODEL_GATEWAY_UNCONFIGURED"); };
  const client: LiteLlmClient = deps.gateway ? createLiteLlmClient(deps.gateway) : {
    upsertModel: unavailable, deleteModel: unavailable, testModel: unavailable, setUser: unavailable, userSpend: unavailable,
    createKey: unavailable, updateKey: unavailable, deleteKey: unavailable, usage: unavailable, complete: unavailable,
  };
  const lookup = async (organizationId: string, id: string, scope?: ResourceScope) => {
    const member = scope && await identity.activeMember(scope.organizationId, scope.memberId);
    if (scope && (!member || !can(member, "model.use"))) return null;
    const [row] = await repository.allowedModels(organizationId, member?.userId, id);
    return row ?? null;
  };
  let runtime: ReturnType<typeof createGatewayRuntime>;
  const quotas = createGatewayQuotas(repository, client, management.directory, accountId => runtime.refresh(accountId));
  runtime = createGatewayRuntime(repository, client, management, secrets, quotas,
    (scope, id) => lookup(scope.organizationId, id, scope));
  const catalog = createGatewayCatalog(repository, client, management.directory, secrets, () => runtime.refresh(), management.extensions);
  const usage = createGatewayUsage(repository, client, management.directory, management.extensions);
  return {
    catalog, quotas, usage, runtime,
    extensions: createExtensionModels(repository, client, management.extensions, !!deps.gateway),
    personalUsage: createPersonalModelUsage({ quota: quotas.allowance, report: (actor, query, personal, now) => usage.report(actor, query, personal, now) }),
    configured: !!deps.gateway,
    /** Lists active capabilities independently of the account's remaining invocation budget. */
    async workspaceCatalog(scope: ResourceScope): Promise<WorkspaceModel[]> {
      const member = await identity.activeMember(scope.organizationId, scope.memberId);
      if (!member || !can(member, "model.use")) return [];
      return (await repository.allowedModels(scope.organizationId, member.userId)).map(row => {
        const config = row.activeConfig!, revision = row.activeRevision ?? 1;
        return { id: row.id, versionId: workspaceVersionId(row.id, revision), revision,
          name: row.name, alias: row.alias, contextWindow: config.contextWindow,
          supportsTools: config.supportsTools, supportsImages: config.supportsImages,
          inputCostPerMillion: config.inputCostPerMillion, outputCostPerMillion: config.outputCostPerMillion };
      });
    },
    async current(scope: ResourceScope) {
      const member = await identity.activeMember(scope.organizationId, scope.memberId);
      if (!member || !can(member, "model.use")) return [];
      return (await repository.allowedModels(scope.organizationId, member.userId)).map(row => asPublication(row, scope.organizationId));
    },
    async visible(scope: ResourceScope, id: string) {
      const row = await lookup(scope.organizationId, id, scope);
      return row && asPublication(row, scope.organizationId);
    },
    async published(organizationId: string, id: string) {
      const row = await lookup(organizationId, id);
      return row && asPublication(row, organizationId);
    },
    async listForOrganization(actor: import("@mothership/identity").Actor, organizationId: string) {
      const org = await identity.requireOrg(actor, organizationId, "model.catalog");
      if (!org.active) throw new GatewayError(409, "MODEL_ORGANIZATION_SUSPENDED");
      const rows = await repository.allowedModels(organizationId);
      return rows.map(row => {
        const { resource, version } = asPublication(row, organizationId);
        // Preserve the organization list response shape. Only resource grants decide visibility.
        return { ...resource, audience: null, versions: [version] };
      });
    },
    async organizationCatalog(actor: import("@mothership/identity").Actor, organizationId: string) {
      await identity.requireOrg(actor, organizationId, "model.catalog");
      return { configured: !!deps.gateway, assigned: (await repository.allowedModels(organizationId))
        .map(row => ({ id: row.id, alias: row.alias, enabled: true })), choices: [] };
    },
    /** Reconciles revocations even when the affected DSH no longer polls its manifest. */
    async reconcile() {
      const outcomes = await Promise.allSettled([runtime.refresh(), catalog.reconcileDeletions()]);
      if (outcomes[0].status === "fulfilled")
        for (const row of await repository.models()) if (row.lastError === syncMessage()) await repository.updateModel(row.id, { lastError: null });
      if (outcomes.some(result => result.status === "rejected")) throw new GatewayError(503, "MODEL_SYNC_FAILED");
    },
  };
}
