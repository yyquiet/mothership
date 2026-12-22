import { can } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import { guardedUpstream, type ResourceScope } from "@mothership/publications";
import type { LiteLlmClient } from "../adapters/gateway";
import { settlementResponse } from "../adapters/settlement";
import { GatewayError, GatewayInferenceError, type GatewayManagement } from "../gateway-types";
import type { CredentialRow, ModelRecord, createGatewayRepository } from "../repositories/gateway";
import { modelRoute } from "./catalog";
import { modelSecrets, syncMessage, tokenHash } from "./gateway-utils";
import type { QuotaContext, createGatewayQuotas } from "./quotas";

const completionFields = new Set(["messages", "tools", "tool_choice", "parallel_tool_calls", "stream", "stream_options", "max_tokens",
  "max_completion_tokens", "temperature", "top_p", "frequency_penalty", "presence_penalty", "stop", "n", "response_format", "reasoning_effort", "seed", "logprobs", "top_logprobs", "logit_bias"]);

/** Issues workspace-scoped virtual keys and rechecks current ownership at every inference entry. */
export function createGatewayRuntime(repository: ReturnType<typeof createGatewayRepository>, client: LiteLlmClient,
  management: GatewayManagement, secrets: ReturnType<typeof modelSecrets>, quotas: ReturnType<typeof createGatewayQuotas>,
  resolve: (scope: ResourceScope, id: string) => Promise<Pick<ModelRecord, "id" | "alias" | "activeRevision"> | null>) {
  async function currentOwner(row: CredentialRow) {
    const scope = await management.runtimeScope(row.workspaceRef);
    if (!scope || scope.organizationId !== row.organizationId || scope.memberId !== row.memberId) return null;
    const member = await management.directory.member(scope);
    return member && member.userId === row.accountId && member.generation === row.generation ? scope : null;
  }
  async function revoke(row: CredentialRow, retainOwnerDenial = false) {
    await repository.updateCredential(row.id, { revoked: true, blocked: true });
    if (row.encryptedKey) await client.deleteKey(secrets.open(row.encryptedKey));
    // Keep only the hash/ownership after native deletion, so old sessions retain the suspension reason.
    if (retainOwnerDenial) await repository.updateCredential(row.id, { encryptedKey: "", allowedModels: [], syncPending: false });
    else await repository.removeCredential(row.id);
  }
  async function syncKey(tx: ReturnType<typeof createGatewayRepository>, row: CredentialRow, context: QuotaContext) {
    const member = await tx.activeMember(management.directory, row);
    const allowedModels = member && member.userId === row.accountId && member.generation === row.generation && can(member, "model.use")
      ? (await tx.allowedModels(row.organizationId, row.accountId)).map(modelRoute) : [];
    const blocked = context.row.paused || context.budget <= 0 || context.used >= context.budget || !allowedModels.length;
    if (row.syncPending || blocked !== row.blocked || JSON.stringify(allowedModels) !== JSON.stringify(row.allowedModels)) {
      // Commit an uncertain upstream write as pending, even if a later edit restores the old values.
      await tx.updateCredential(row.id, { syncPending: true, blocked: true });
      await client.updateKey({ key: secrets.open(row.encryptedKey), models: allowedModels, blocked });
      row = await tx.updateCredential(row.id, { allowedModels, blocked, syncPending: false });
    }
    return row;
  }
  return {
    /** The existing instance credential is required to retrieve a new or rotated virtual key. */
    async issue(scope: ResourceScope, request: Request) {
      const reference = management.runtimeReference(request), member = await management.directory.member(scope);
      if (!reference || !member) throw new GatewayError(403, "MODEL_CREDENTIAL_DENIED");
      const actual = await management.runtimeScope(reference);
      if (!actual || actual.organizationId !== scope.organizationId || actual.memberId !== scope.memberId)
        throw new GatewayError(403, "MODEL_WORKSPACE_EXPIRED");
      return quotas.withAccount(member.userId, async context => {
        let row = await context.repository.workspaceCredential(scope.memberId, member.generation, reference);
        if (row?.revoked) { await revoke(row); row = null; }
        if (!row) {
          const allowedModels = can(member, "model.use")
            ? (await context.repository.allowedModels(scope.organizationId, member.userId)).map(modelRoute) : [];
          const blocked = context.row.paused || context.budget <= 0 || context.used >= context.budget || !allowedModels.length;
          const { key } = await client.createKey({ userId: context.userId, models: allowedModels, blocked,
            metadata: { mothershipOrganizationId: scope.organizationId, mothershipWorkspaceId: reference } });
          row = await context.repository.addCredential({ accountId: member.userId, organizationId: scope.organizationId,
            memberId: scope.memberId, generation: member.generation, workspaceRef: reference,
            tokenHash: tokenHash(secrets.credential(key)), encryptedKey: secrets.seal(key), allowedModels, blocked });
        } else row = await syncKey(context.repository, row, context);
        return { key: secrets.credential(secrets.open(row.encryptedKey)) };
      });
    },
    /** Permission changes are applied to upstream keys; retained failures remain revoked locally. */
    async refresh(accountId?: string) {
      let failed = false;
      for (const row of await repository.credentials(accountId)) {
        try {
          if (row.revoked && !row.encryptedKey) continue;
          if (!await currentOwner(row)) { await revoke(row, true); continue; }
          if (row.revoked) { await revoke(row); continue; }
          await quotas.withAccount(row.accountId, context => syncKey(context.repository, row, context));
        } catch { failed = true; }
      }
      if (failed) throw new GatewayError(503, "MODEL_SYNC_FAILED");
    },
    async rotate(actor: Actor, id: string) {
      const account = await repository.account(id);
      if (!account) throw new GatewayError(404, "MODEL_QUOTA_NOT_FOUND");
      const previous = await repository.locked(["account:" + account.accountId], async tx => {
        await tx.authorize(actor.userId, ["budget.rotate"]);
        const rows = await tx.credentials(account.accountId);
        for (const row of rows) await tx.updateCredential(row.id, { revoked: true, blocked: true });
        await tx.audit(actor.userId, "credential.rotate", [id], {});
        return rows;
      });
      try {
        for (const row of previous) await revoke(row);
      } catch { await repository.updateAccount(id, { syncError: syncMessage() }); throw new GatewayError(503, "MODEL_SYNC_FAILED"); }
      return { rotated: true };
    },
    async complete(request: Request, id: string, fallback: ResourceScope | null) {
      const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
      let credential = bearer ? await repository.credential(tokenHash(bearer)) : null;
      if (!credential && fallback) {
        const issued = await this.issue(fallback, request);
        credential = await repository.credential(tokenHash(issued.key));
      }
      if (!credential) throw new GatewayInferenceError(401, "模型访问凭据已失效。", "invalid_api_key", "authentication_error");
      const scope = await currentOwner(credential);
      if (!scope) throw new GatewayInferenceError(403, "当前工作台或成员已停用。", "mothership_owner_inactive");
      if (credential.revoked) throw new GatewayInferenceError(401, "模型访问凭据已失效。", "invalid_api_key", "authentication_error");
      const target = await resolve(scope, id);
      if (!target) throw new GatewayInferenceError(403, "此模型不可用或当前账号未获授权。", "mothership_model_unavailable");
      let body: unknown;
      try { body = await request.json(); } catch { throw new GatewayError(400, "MODEL_REQUEST_JSON_INVALID"); }
      if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages) ||
        !("model" in body) || body.model !== target.alias) throw new GatewayError(400, "MODEL_REQUEST_MISMATCH");
      const input = Object.fromEntries(Object.entries(body).filter(([name]) => completionFields.has(name)));
      const current = credential;
      const key = await quotas.withAccount(current.accountId, async context => {
        if (context.row.paused) throw new GatewayInferenceError(403, "企业模型访问已暂停，请联系系统管理员。", "mothership_account_paused");
        if (context.budget <= 0 || context.used >= context.budget)
          throw new GatewayInferenceError(429, "本周期额度已用完，请联系系统管理员。", "insufficient_quota", "insufficient_quota");
        const synced = await syncKey(context.repository, current, context);
        if (synced.revoked || synced.blocked || !synced.allowedModels.includes(modelRoute(target)))
          throw new GatewayInferenceError(403, "模型授权配置尚未同步完成，请稍后重试。", "mothership_authorization_pending");
        return secrets.open(synced.encryptedKey);
      });
      const stillAllowed = async () => {
        const row = await repository.credential(current.tokenHash);
        if (!row || row.revoked || row.blocked) return false;
        const currentScope = await currentOwner(row);
        if (!currentScope || !await resolve(currentScope, id)) return false;
        const account = (await repository.accounts()).find(item => item.accountId === row.accountId);
        return !!account && !account.paused && Number(account.budget ?? (await repository.settings()).defaultBudget) > 0;
      };
      return guardedUpstream(request, stillAllowed, async signal => {
        if (signal.aborted) return new Response(null, { status: 499 });
        // LiteLLM loses terminal usage on early cancellation; only client delivery follows this gate.
        const response = await client.complete({ ...input, model: modelRoute(target), user: "mothership:" + current.accountId,
          ...(input.stream === true ? { stream_options: { include_usage: true } } : {}),
          metadata: { mothershipOrganizationId: scope.organizationId, mothershipWorkspaceId: current.workspaceRef } }, key, AbortSignal.timeout(600_000));
        if (response.ok) return settlementResponse(response, signal);
        return response;
      }, ["content-type"]);
    },
  };
}
