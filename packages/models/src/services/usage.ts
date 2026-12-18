import type { Actor } from "@mothership/identity";
import type { UsageBucket, UsageReport, UsageTotals } from "../../contracts";
import type { LiteLlmClient, LiteUsageRow } from "../adapters/gateway";
import { GatewayError, type GatewayDirectory, type GatewayManagement } from "../gateway-types";
import type { createGatewayRepository } from "../repositories/gateway";
import { reportWindow } from "./gateway-utils";
import { extensionPrefix } from "./extensions";

const emptyTotals = (): UsageTotals => ({ spend: 0, inputTokens: 0, outputTokens: 0, requests: 0, pending: 0 });
const add = (target: UsageTotals, row: LiteUsageRow) => {
  target.requests++;
  if (row.pending || row.spend === null) { target.pending++; return; }
  target.spend += row.spend;
  target.inputTokens += row.inputTokens;
  target.outputTokens += row.outputTokens;
};

/** Groups only trusted account/org attribution and uses the exact same rows for every report view. */
export function createGatewayUsage(repository: ReturnType<typeof createGatewayRepository>, client: LiteLlmClient, directory: GatewayDirectory, extensions?: GatewayManagement["extensions"]) {
  return {
    async rows(query: Record<string, string | undefined>, accountId?: string, now?: Date) {
      const window = reportWindow(query, now);
      const userId = accountId ? "mothership:" + accountId : query.extensionId ? extensionPrefix + query.extensionId : undefined;
      const rows = await client.usage({ ...window, userId });
      const from = Date.parse(window.from), to = Date.parse(window.to);
      return { window, rows: rows.filter(row => {
        if (row.test || (userId ? row.userId !== userId : !row.userId.startsWith("mothership:") && !row.userId.startsWith(extensionPrefix))) return false;
        const started = Date.parse(row.startedAt);
        return started >= from && started < to;
      }) };
    },
    async report(actor: Actor, query: Record<string, string | undefined>, personal = false, now?: Date): Promise<UsageReport> {
      if (personal && Object.keys(query).some(key => !["period", "from", "to"].includes(key)))
        throw new GatewayError(400, "MODEL_USAGE_PERSONAL_FILTER");
      reportWindow(query, now);
      if (query.extensionId && (query.accountId || query.organizationId)) throw new GatewayError(422, "MODEL_USAGE_FILTER_CONFLICT");
      const instances = personal || query.accountId || query.organizationId ? [] : await extensions?.() ?? [];
      const extensionMap = new Map(instances.map(item => [extensionPrefix + item.id, item]));
      if (query.extensionId && !extensionMap.has(extensionPrefix + query.extensionId)) throw new GatewayError(422, "MODEL_USAGE_EXTENSION_MISSING");
      const accounts = query.extensionId ? [] : personal ? [await directory.account(actor.userId)].filter(account => account !== null) : await directory.accounts(actor);
      const accountMap = new Map(accounts.map(account => [account.id, account]));
      if (query.accountId && !accountMap.has(query.accountId)) throw new GatewayError(422, "MODEL_ACCOUNT_NOT_FOUND");
      const organizations = query.extensionId ? [] : personal ? accounts.flatMap(account => account.organizations) : await directory.organizations(actor);
      if (query.organizationId && !organizations.some(org => org.id === query.organizationId)) throw new GatewayError(422, "MODEL_USAGE_ORGANIZATION_MISSING");
      const models = await repository.models(true), modelMap = new Map(models.map(model => [model.id, model]));
      if (query.modelId && !modelMap.has(query.modelId)) throw new GatewayError(422, "MODEL_NOT_FOUND");
      const accountId = personal ? actor.userId : query.accountId;
      const { window, rows } = await this.rows(query, accountId, now);
      const orgMap = new Map(organizations.map(org => [org.id, org]));
      const byExtension = new Map<string, UsageBucket>();
      const totals = emptyTotals(), groups = { organizations: new Map<string, UsageBucket>(), models: new Map<string, UsageBucket>(), accounts: new Map<string, UsageBucket>() };
      for (const row of rows) {
        const extension = extensionMap.get(row.userId);
        const account = row.userId.startsWith("mothership:") ? accountMap.get(row.userId.slice("mothership:".length)) : undefined;
        if (!account && !extension || query.extensionId && extension?.id !== query.extensionId ||
          query.organizationId && row.organizationId !== query.organizationId) continue;
        const routeId = /^mothership-model-([0-9a-f-]{36})-r\d+$/.exec(row.model)?.[1];
        const started = Date.parse(row.startedAt);
        const model = routeId ? modelMap.get(routeId) : models.find(model => model.alias === row.model &&
          model.createdAt.getTime() <= started && (!model.deletedAt || started < model.deletedAt.getTime()));
        if (query.modelId && model?.id !== query.modelId) continue;
        const orgId = row.organizationId ?? "platform";
        const orgName = orgMap.get(orgId)?.name ?? (row.organizationId ? "历史组织" : "系统连接测试");
        const buckets: [Map<string, UsageBucket>, string, string, string?][] = [
          [groups.models, model?.id ?? row.model, model?.name ?? "连接测试 / 历史模型"],
        ];
        if (extension) buckets.push([byExtension, extension.id, extension.key]);
        else if (account) buckets.push([groups.organizations, orgId, orgName], [groups.accounts, account.id, account.name, account.email]);
        add(totals, row);
        for (const [group, id, name, email] of buckets) {
          let bucket = group.get(id);
          if (!bucket) { bucket = { id, name, ...(email ? { email } : {}), ...emptyTotals() }; group.set(id, bucket); }
          add(bucket, row);
        }
      }
      const sorted = (group: Map<string, UsageBucket>) => [...group.values()].sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
      return { ...window, updatedAt: new Date().toISOString(), totals, organizations: sorted(groups.organizations),
        models: sorted(groups.models), accounts: personal ? [] : sorted(groups.accounts), ...(personal ? {} : { extensions: sorted(byExtension) }) };
    },
  };
}
