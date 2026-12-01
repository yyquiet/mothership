import type { Actor } from "@mothership/identity";
import type { UsageBucket, UsageReport, UsageTotals } from "../../contracts";
import type { LiteLlmClient, LiteUsageRow } from "../adapters/gateway";
import { GatewayError, type GatewayDirectory } from "../gateway-types";
import type { createGatewayRepository } from "../repositories/gateway";
import { reportWindow } from "./gateway-utils";

const emptyTotals = (): UsageTotals => ({ spend: 0, inputTokens: 0, outputTokens: 0, requests: 0, pending: 0 });
const add = (target: UsageTotals, row: LiteUsageRow) => {
  target.requests++;
  if (row.pending || row.spend === null) { target.pending++; return; }
  target.spend += row.spend;
  target.inputTokens += row.inputTokens;
  target.outputTokens += row.outputTokens;
};

/** Groups only trusted account/org attribution and uses the exact same rows for every report view. */
export function createGatewayUsage(repository: ReturnType<typeof createGatewayRepository>, client: LiteLlmClient, directory: GatewayDirectory) {
  return {
    async rows(query: Record<string, string | undefined>, accountId?: string, now?: Date) {
      const window = reportWindow(query, now);
      const rows = await client.usage({ ...window, ...(accountId ? { userId: "mothership:" + accountId } : {}) });
      return { window, rows: rows.filter(row => !row.test && row.userId.startsWith("mothership:") &&
        (!accountId || row.userId === "mothership:" + accountId) && Date.parse(row.startedAt) >= Date.parse(window.from) && Date.parse(row.startedAt) < Date.parse(window.to)) };
    },
    async report(actor: Actor, query: Record<string, string | undefined>, personal = false, now?: Date): Promise<UsageReport> {
      if (personal && Object.keys(query).some(key => !["period", "from", "to"].includes(key)))
        throw new GatewayError(400, "个人用量只能查询本人，支持时间范围筛选。");
      reportWindow(query, now);
      const accounts = personal ? [await directory.account(actor.userId)].filter(account => account !== null) : await directory.accounts(actor);
      const accountMap = new Map(accounts.map(account => [account.id, account]));
      if (query.accountId && !accountMap.has(query.accountId)) throw new GatewayError(422, "账号不存在。");
      const organizations = personal ? accounts.flatMap(account => account.organizations) : await directory.organizations(actor);
      if (query.organizationId && !organizations.some(org => org.id === query.organizationId)) throw new GatewayError(422, "组织不存在。");
      const models = await repository.models(true), modelMap = new Map(models.map(model => [model.id, model]));
      if (query.modelId && !modelMap.has(query.modelId)) throw new GatewayError(422, "模型不存在。");
      const accountId = personal ? actor.userId : query.accountId;
      const { window, rows } = await this.rows(query, accountId, now);
      const orgMap = new Map(organizations.map(org => [org.id, org]));
      const totals = emptyTotals(), groups = { organizations: new Map<string, UsageBucket>(), models: new Map<string, UsageBucket>(), accounts: new Map<string, UsageBucket>() };
      for (const row of rows) {
        const userId = row.userId.slice("mothership:".length), account = accountMap.get(userId);
        if (!account || query.organizationId && row.organizationId !== query.organizationId) continue;
        const routeId = /^mothership-model-([0-9a-f-]{36})-r\d+$/.exec(row.model)?.[1];
        const started = Date.parse(row.startedAt);
        const model = routeId ? modelMap.get(routeId) : models.find(model => model.alias === row.model &&
          model.createdAt.getTime() <= started && (!model.deletedAt || started < model.deletedAt.getTime()));
        if (query.modelId && model?.id !== query.modelId) continue;
        const orgId = row.organizationId ?? "platform";
        const orgName = orgMap.get(orgId)?.name ?? (row.organizationId ? "历史组织" : "系统连接测试");
        const buckets = [
          [groups.organizations, orgId, orgName, undefined],
          [groups.models, model?.id ?? row.model, model?.name ?? "连接测试 / 历史模型", undefined],
          [groups.accounts, account.id, account.name, account.email],
        ] as const;
        add(totals, row);
        for (const [group, id, name, email] of buckets) {
          let bucket = group.get(id);
          if (!bucket) { bucket = { id, name, ...(email ? { email } : {}), ...emptyTotals() }; group.set(id, bucket); }
          add(bucket, row);
        }
      }
      const sorted = (group: Map<string, UsageBucket>) => [...group.values()].sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
      return { ...window, updatedAt: new Date().toISOString(), totals, organizations: sorted(groups.organizations),
        models: sorted(groups.models), accounts: personal ? [] : sorted(groups.accounts) };
    },
  };
}
