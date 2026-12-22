import { publicModelError, publicTestResult, storedTestResult } from "../test-results";
import { modelMessages } from "../errors";
import { can } from "@mothership/authorization";
import { isModelTestVerified } from "../../contracts";
import type { Actor } from "@mothership/identity";
import type { CreateGatewayModel, GatewayModel, GatewayModelConfig, ModelTestResult } from "../../contracts";
import type { LiteLlmClient } from "../adapters/gateway";
import { GatewayError, type GatewayDirectory, type GatewayManagement } from "../gateway-types";
import type { ModelRow, createGatewayRepository } from "../repositories/gateway";
import { modelSecrets, syncMessage, validMoney } from "./gateway-utils";

/** A revision uses an immutable upstream route so failed candidate activation cannot replace a running route. */
export const modelRoute = (row: Pick<ModelRow, "id" | "activeRevision">) => `mothership-model-${row.id}-r${row.activeRevision}`;
export const modelRouteId = (row: Pick<ModelRow, "id" | "activeRevision">) => `${row.id}-r${row.activeRevision}`;

type ModelPatch = Partial<Pick<CreateGatewayModel, "name" | "config" | "apiKey" | "organizationIds" | "userIds">>
  & { extensionIds?: string[]; extensionRevisions?: Record<string, number>; grantRevision?: number; enabled?: boolean };

/** The HTTP boundary and transaction must enforce the same rights for mixed patches. */
export function modelActions(input: ModelPatch, create = false) {
  const actions: string[] = [];
  if (input.organizationIds !== undefined || input.userIds !== undefined || input.extensionIds !== undefined) actions.push("model.grant");
  if (input.enabled !== undefined) actions.push("model.enable");
  if (create) actions.push("model.create");
  else if (!actions.length || input.name !== undefined || input.config !== undefined || input.apiKey !== undefined)
    actions.push("model.update");
  return actions;
}

/** The legacy column is shared. Only replace a summary still owned by the previous test. */
function hasTestSummary(row: ModelRow) {
  return !!row.lastError && row.lastError === storedTestResult(row.testResult)?.checks.find(check => check.status === "failed")?.message;
}

/** Formats only public administration data; neither candidate nor enabled secrets can reach the response. */
export function publicModel(row: ModelRow): GatewayModel {
  const testResult = storedTestResult(row.testResult);
  return { id: row.id, name: row.name, alias: row.alias, config: row.config, hasApiKey: !!row.apiKey,
    enabled: row.enabled, organizationIds: row.organizationIds, userIds: row.userIds, extensionIds: row.extensionIds ?? [], grantRevision: row.grantRevision, revision: row.revision, activeRevision: row.activeRevision,
    testStatus: row.testedRevision === row.revision && isModelTestVerified(row.config, testResult) ? "verified" : testResult && !testResult.ok ? "failed" : "untested",
    testedAt: testResult?.testedAt ?? null, lastError: row.lastError ? publicModelError(row.lastError) ?? modelMessages.MODEL_CONFIGURATION_FAILED : null,
    testResult };
}

/** A write-only operator receives revision tokens without the provider settings or grant lists. */
function mutationResult(actor: Actor, row: ModelRow) {
  return can(actor, "model.read") ? publicModel(row) : { id: row.id, revision: row.revision, grantRevision: row.grantRevision };
}

/** Validates provider-neutral model configuration at the management boundary. */
export function validateModelConfig(config: GatewayModelConfig) {
  let url: URL;
  try { url = new URL(config.baseURL); } catch { throw new GatewayError(422, "MODEL_URL_INVALID"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new GatewayError(422, "MODEL_URL_UNSAFE");
  if (!config.model.trim() || /[\r\n\0]/.test(config.model)) throw new GatewayError(422, "MODEL_PROVIDER_ID_INVALID");
  for (const cost of [config.inputCostPerMillion, config.outputCostPerMillion, config.cacheReadCostPerMillion, config.cacheWriteCostPerMillion])
    if (cost !== undefined) validMoney(cost);
  return { ...config, model: config.model.trim(), baseURL: url.href.replace(/\/$/, "") };
}

/** Owns platform model candidates, tests, explicit activation and organization scopes. */
export function createGatewayCatalog(repository: ReturnType<typeof createGatewayRepository>, client: LiteLlmClient,
  directory: GatewayDirectory, secrets: ReturnType<typeof modelSecrets>, refresh: () => Promise<void>, extensions?: GatewayManagement["extensions"]) {
  const requireModel = async (id: string) => {
    const row = await repository.model(id);
    if (!row || row.deletedAt) throw new GatewayError(404, "MODEL_NOT_FOUND");
    return row;
  };
  const scope = async (actor: Actor, ids: string[] | null) => {
    if (ids === null) return null;
    const distinct = [...new Set(ids)];
    if (!distinct.length) return distinct;
    const known = new Set((await directory.organizations(actor)).map(org => org.id));
    if (distinct.some(id => !known.has(id))) throw new GatewayError(422, "MODEL_ORGANIZATION_INVALID");
    return distinct;
  };
  const finishDeletion = async (row: ModelRow) => {
    // Include unconfirmed writes: a native activation may have succeeded before its reply was lost.
    for (let revision = 1; revision <= row.revision; revision++) await client.deleteModel(`${row.id}-r${revision}`);
    await repository.updateModel(row.id, { deletionPending: false, lastError: null });
  };
  const deletionMessage = modelMessages.MODEL_CLEANUP_PENDING;
  return {
    requireModel,
    async list(actor: Actor) {
      const models = (await repository.models()).map(publicModel);
      const granted = new Set(models.flatMap((model) => model.extensionIds ?? []));
      return { configured: true, models, organizations: await directory.organizations(actor),
        // 已授权但当前版本不再声明 models 的扩展仍需返回名称和修订，供查看、保留和撤销。
        extensions: (await extensions?.() ?? []).filter(item => item.installed || granted.has(item.id))
          .map(({ id, key, installed, active, installationRevision }) => ({ id, key, installed, active, installationRevision })) };
    },
    async create(actor: Actor, input: CreateGatewayModel) {
      if (!input.name.trim() || !input.apiKey.trim() || /[\r\n\0]/.test(input.apiKey)) throw new GatewayError(422, "MODEL_CREDENTIALS_REQUIRED");
      if (/^(preview|demo)\//i.test(input.alias)) throw new GatewayError(422, "MODEL_DEMO_ALIAS");
      const config = validateModelConfig(input.config), organizationIds = await scope(actor, input.organizationIds === undefined ? [] : input.organizationIds);
      const userIds = [...new Set(input.userIds)];
      return repository.locked(["alias:" + input.alias], async tx => {
        await tx.authorize(actor.userId, modelActions(input, true));
        const row = await tx.addModel({ name: input.name.trim(), alias: input.alias, config, apiKey: secrets.seal(input.apiKey) },
          { organizationIds, userIds });
        await tx.audit(actor.userId, "model.create", [row.id], { alias: row.alias, organizationIds, userIds });
        return mutationResult(actor, row);
      });
    },
    async update(actor: Actor, id: string, input: ModelPatch) {
      if ((input.userIds !== undefined || input.extensionIds !== undefined) && input.organizationIds === undefined)
        throw new GatewayError(422, "MODEL_GRANT_INCOMPLETE");
      if (input.organizationIds !== undefined && [input.name, input.config, input.apiKey, input.enabled].some((value) => value !== undefined))
        throw new GatewayError(422, "MODEL_GRANT_SEPARATE");
      if (input.organizationIds !== undefined && input.grantRevision === undefined)
        throw new GatewayError(422, "MODEL_GRANT_REVISION_REQUIRED");
      const ids = input.organizationIds === undefined ? undefined : await scope(actor, input.organizationIds);
      let result = await repository.locked(["model:" + id], async tx => {
        await tx.authorize(actor.userId, modelActions(input));
        const existing = ids !== undefined ? (await tx.model(id))?.extensionIds : undefined;
        const requested = [...new Set(input.extensionIds ?? existing)];
        const available = await tx.extensions(extensions, [...new Set([...requested, ...existing ?? []])]);
        const row = await tx.model(id, { forUpdate: true }); if (!row || row.deletedAt) throw new GatewayError(404, "MODEL_NOT_FOUND");
        if (input.name !== undefined && !input.name.trim()) throw new GatewayError(422, "MODEL_NAME_REQUIRED");
        if (input.enabled === true) throw new GatewayError(409, "MODEL_ACTIVATION_REQUIRED");
        const changed = input.config !== undefined || !!input.apiKey;
        if (input.apiKey && /[\r\n\0]/.test(input.apiKey)) throw new GatewayError(422, "MODEL_KEY_INVALID");
        if (ids !== undefined && row.grantRevision !== input.grantRevision)
          throw new GatewayError(409, "MODEL_GRANT_CHANGED");
        // 仅修改组织或个人的调用方不提交扩展范围，沿用锁内读取的授权。
        if (input.extensionIds !== undefined) {
          const byId = new Map(available.map(item => [item.id, item]));
          for (const key of requested) {
            const item = byId.get(key);
            if (!item || input.extensionRevisions?.[key] === undefined)
              throw new GatewayError(422, "MODEL_EXTENSION_REVISION_REQUIRED");
            if (item.installationRevision !== input.extensionRevisions[key])
              throw new GatewayError(409, "MODEL_EXTENSION_GRANT_CHANGED");
            if (!item.installed && !existing?.includes(key)) throw new GatewayError(422, "MODEL_EXTENSION_REQUIRED");
          }
        }
        const grants = ids === undefined ? undefined : { organizationIds: ids, userIds: [...new Set(input.userIds ?? row.userIds)],
          extensionIds: requested };
        const updated = await tx.updateModel(id, { ...(input.name === undefined ? {} : { name: input.name.trim() }),
          ...(input.config ? { config: validateModelConfig(input.config) } : {}), ...(input.apiKey ? { apiKey: secrets.seal(input.apiKey) } : {}),
          ...(grants ? { grantRevision: row.grantRevision + 1 } : {}), ...(input.enabled === false ? { enabled: false } : {}),
          ...(changed ? { revision: row.revision + 1, testedRevision: null, testResult: null,
            ...(hasTestSummary(row) ? { lastError: null } : {}) } : {}) }, grants);
        if (grants) {
          for (const installation of requested) if (!row.extensionIds?.includes(installation))
            await tx.extensionEvent?.(installation, actor.userId, { action: "grant", modelId: id });
          for (const installation of row.extensionIds ?? []) if (!requested.includes(installation))
            await tx.extensionEvent?.(installation, actor.userId, { action: "revoke", modelId: id });
        }
        await tx.audit(actor.userId, "model.update", [id], { enabled: updated.enabled, revision: updated.revision, ...grants });
        return updated;
      });
      if (input.enabled === false || ids !== undefined) {
        try {
          await refresh();
          if (result.lastError === syncMessage()) result = await repository.updateModel(id, { lastError: null });
        } catch { await repository.updateModel(id, { lastError: syncMessage() }); throw new GatewayError(503, "MODEL_SYNC_FAILED"); }
      }
      return mutationResult(actor, result);
    },
    async test(actor: Actor, id: string) {
      const row = await requireModel(id);
      let result: ModelTestResult;
      try {
        result = await client.testModel({ id: row.id, alias: row.alias, config: row.config, apiKey: secrets.open(row.apiKey), actorId: actor.userId,
          revision: row.revision });
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        result = { ok: false, testedAt: new Date().toISOString(), checks: [
          { id: "connection", status: "failed", code: error.code, message: error.message },
          { id: "completion", status: "skipped" }, { id: "stream", status: "skipped" }, { id: "usage", status: "skipped" },
        ] };
      }
      result = publicTestResult(result);
      // A completed system call must remain traceable even if the candidate changed during the probe.
      await repository.audit(actor.userId, "model.test", [id], { revision: row.revision, ok: result.ok, testedAt: result.testedAt });
      await repository.locked(["model:" + id], async tx => {
        await tx.authorize(actor.userId, ["model.test"]);
        // Refresh writes lastError outside the advisory lock. Serialize the summary decision with those writes.
        const current = await tx.model(id, { forUpdate: true });
        if (!current || current.deletedAt) throw new GatewayError(404, "MODEL_NOT_FOUND");
        if (current?.revision !== row.revision) throw new GatewayError(409, "MODEL_REVISION_CHANGED");
        // A probe never refreshes workspace credentials. Keep a sync failure recorded during the probe.
        const summary = result.ok ? null : result.checks.find(check => check.status === "failed")?.message ?? "模型连接验证失败，请检查配置。";
        await tx.updateModel(id, { testedRevision: row.revision, testResult: result,
          ...(!current.lastError || hasTestSummary(current) ? { lastError: summary } : {}) });
      });
      return result;
    },
    async enable(actor: Actor, id: string) {
      const result = await repository.locked(["model:" + id], async tx => {
        await tx.authorize(actor.userId, ["model.enable"]);
        const row = await tx.model(id);
        if (!row || row.deletedAt) throw new GatewayError(404, "MODEL_NOT_FOUND");
        if (row.testedRevision !== row.revision || !isModelTestVerified(row.config, storedTestResult(row.testResult))) throw new GatewayError(409, "MODEL_TEST_REQUIRED");
        await client.upsertModel({ id: `${id}-r${row.revision}`, alias: modelRoute({ id, activeRevision: row.revision }),
          config: row.config, apiKey: secrets.open(row.apiKey) });
        return tx.updateModel(id, { enabled: true, activeConfig: row.config, activeApiKey: row.apiKey, activeRevision: row.revision, lastError: null });
      });
      try { await refresh(); } catch { await repository.updateModel(id, { lastError: syncMessage() }); throw new GatewayError(503, "MODEL_SYNC_FAILED"); }
      await repository.audit(actor.userId, "model.enable", [id], { revision: result.activeRevision });
      return mutationResult(actor, result);
    },
    async remove(actor: Actor, id: string) {
      const row = await repository.locked(["model:" + id], async tx => {
        await tx.authorize(actor.userId, ["model.delete"]);
        // 与授权修改、扩展卸载保持相同锁序。等待安装锁时卸载可能已提交，不能重复记录撤权。
        const snapshot = await tx.model(id);
        const installationIds = snapshot?.extensionIds;
        if (installationIds?.length) await tx.extensions(extensions, installationIds);
        const current = installationIds?.length ? await tx.model(id, { forUpdate: true }) : snapshot;
        if (!current) throw new GatewayError(404, "MODEL_NOT_FOUND");
        if (current.deletedAt) return current;
        const removed = await tx.updateModel(id, { enabled: false, deletedAt: new Date(), deletionPending: true,
          apiKey: "", activeApiKey: null, lastError: null }, { organizationIds: [], userIds: [] });
        for (const installation of current.extensionIds ?? [])
          await tx.extensionEvent?.(installation, actor.userId, { action: "revoke", modelId: id });
        await tx.audit(actor.userId, "model.delete", [id], { name: current.name, alias: current.alias });
        return removed;
      });
      if (!row.deletionPending) return { deleted: true };
      // Missing native routes are safe even if an unrelated key's allowlist is still retrying.
      const [, cleanup] = await Promise.allSettled([refresh(), finishDeletion(row)]);
      if (cleanup.status === "rejected") {
        await repository.updateModel(id, { lastError: deletionMessage });
        throw new GatewayError(503, "MODEL_CLEANUP_PENDING");
      }
      return { deleted: true };
    },
    async reconcileDeletions() {
      let failed = false;
      for (const row of await repository.models(true)) if (row.deletedAt && row.deletionPending) {
        try { await finishDeletion(row); }
        catch { failed = true; await repository.updateModel(row.id, { lastError: deletionMessage }); }
      }
      if (failed) throw new GatewayError(503, "MODEL_CLEANUP_PENDING");
    },
  };
}
