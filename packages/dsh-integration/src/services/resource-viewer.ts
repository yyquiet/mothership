import type { AgentDefinition } from "@mothership/agents";
import type { Actor, createIdentityModule } from "@mothership/identity";
import { projectMemberMcp } from "@mothership/mcp";
import type { BudgetPeriod, PersonalModelUsage, UsageBucket, UsageTotals, WorkspaceModel } from "@mothership/models/contracts";
import { PublicationError, type ResourceScope } from "@mothership/publications";
import { skillVersionFiles, type SkillDefinition, type createSkillsModule } from "@mothership/skills";
import type { DshPersonalUsage, DshResourceCatalog, DshResourceDetail, DshResourceSummary, DshResourceVersion, DshWorkbenchAccount } from "../../contracts";

/** The gateway supplies a session-bound actor and the workspace's verified membership and instance. */
export type DshViewerContext = { actor: Actor; scope: ResourceScope; workspaceId: string };

type Publication<Definition = unknown> = {
  resource: { id: string; key: string; name: string };
  version: { id: string; name?: string; number: number; definition: Definition };
};
type AgentPublication = Publication<AgentDefinition> & { current: boolean; skills: Publication[]; mcp: Publication[] };
type CatalogSource = { current(scope: ResourceScope): Promise<Publication[]> };
type Directory = ReturnType<typeof createIdentityModule>["directory"];

/** Narrow views of public module APIs needed by the browser resource viewer. */
export type DshViewerSources = {
  identity: { directory: Pick<Directory, "account"> & { member(scope: ResourceScope): Promise<{ userId: string } | null> } };
  models: {
    workspaceCatalog(scope: ResourceScope): Promise<WorkspaceModel[]>;
    personalUsage(actor: Actor): Promise<PersonalModelUsage>;
  };
  skills: CatalogSource & Pick<ReturnType<typeof createSkillsModule>, "previewVersion">;
  mcp: CatalogSource;
  agents: { roster(scope: ResourceScope): Promise<AgentPublication[]> };
};

type Release =
  | { kind: "model"; item: Publication; model: WorkspaceModel; current: true }
  | { kind: "skill" | "mcp"; item: Publication; current: boolean }
  | { kind: "agent"; item: AgentPublication; current: boolean };

const kinds = { model: 0, skill: 1, mcp: 2, agent: 3 };
const organization = (account: Awaited<ReturnType<Directory["account"]>>, scope: ResourceScope) =>
  account?.organizations.find(({ id, active }) => id === scope.organizationId && active);

function publicationDisplay(kind: Release["kind"], { resource, version }: Publication, includeTools = false) {
  const name = version.name ?? resource.name;
  if (kind === "mcp") return projectMemberMcp(version.definition, { name, includeTools });
  const definition = version.definition as { description?: string } | undefined;
  return { name, description: definition?.description ?? "", tools: [] };
}

function versionSummary({ item, current, kind }: Release, name = publicationDisplay(kind, item).name): DshResourceVersion {
  return { versionId: item.version.id, number: item.version.number, name, current };
}

function resourceSummary(releases: Release[], selected = releases[0]!, display = publicationDisplay(selected.kind, selected.item)): DshResourceSummary {
  const { item: { resource }, kind } = selected;
  const version = versionSummary(selected, display.name);
  return {
    ...version, id: resource.id, kind, key: resource.key, description: display.description,
    access: kind === "agent" || selected.current ? "direct" : "agent",
    versions: releases.map(release => release === selected ? version : versionSummary(release)),
    ...(selected.kind === "model" && { contextWindow: selected.model.contextWindow,
      supportsTools: selected.model.supportsTools, supportsImages: selected.model.supportsImages }),
    ...(selected.kind === "mcp" && { toolCount: projectMemberMcp(selected.item.version.definition).tools.length }),
    ...(selected.kind === "agent" && { skillCount: selected.item.skills.length, mcpCount: selected.item.mcp.length }),
  };
}

function dependencies(kind: "skill" | "mcp", items: Publication[]): NonNullable<DshResourceDetail["dependencies"]> {
  return items.map(item => ({ id: item.resource.id, kind, name: publicationDisplay(kind, item).name, versionId: item.version.id, number: item.version.number }));
}

function resourceDetail(releases: Release[], selected: Release): DshResourceDetail {
  const display = publicationDisplay(selected.kind, selected.item, true);
  const result = { resource: resourceSummary(releases, selected, display), version: versionSummary(selected, display.name) };
  const { item: { resource, version }, kind } = selected;
  switch (kind) {
    case "model": {
      const { alias, contextWindow, supportsTools, supportsImages, inputCostPerMillion, outputCostPerMillion } = selected.model;
      return { ...result, model: { alias, contextWindow, supportsTools, supportsImages, inputCostPerMillion, outputCostPerMillion } };
    }
    case "skill":
      return { ...result, files: skillVersionFiles(version.definition as SkillDefinition, resource.key, version.number) };
    case "mcp":
      return { ...result, tools: display.tools };
    case "agent":
      return { ...result, instructions: selected.item.version.definition.instructions,
        dependencies: [...dependencies("skill", selected.item.skills), ...dependencies("mcp", selected.item.mcp)] };
  }
}

function dependencyReleases(kind: "skill" | "mcp", items: Publication[], current: boolean): Release[] {
  return items.map(item => ({ kind, item, current }));
}

function rosterReleases(roster: AgentPublication[]): Release[] {
  const releases: Release[] = roster.map(item => ({ kind: "agent", item, current: item.current }));
  for (const item of roster) releases.push(...dependencyReleases("skill", item.skills, false), ...dependencyReleases("mcp", item.mcp, false));
  return releases;
}

function groupReleases(releases: Release[]) {
  const catalog = new Map<string, Release[]>();
  for (const release of releases) {
    const { resource, version } = release.item;
    const versions = catalog.get(resource.id);
    if (!versions) catalog.set(resource.id, [release]);
    // Direct releases are inserted before the same version from an Agent pin.
    else if (versions.every(row => row.item.version.id !== version.id)) versions.push(release);
  }
  for (const versions of catalog.values()) versions.sort((a, b) => Number(b.current) - Number(a.current) || b.item.version.number - a.item.version.number);
  return catalog;
}

function usageTotals({ spend, inputTokens, outputTokens, requests, pending }: UsageTotals): UsageTotals {
  return { spend, inputTokens, outputTokens, requests, pending };
}

function usageBucket({ id, name, ...totals }: UsageBucket) {
  return { id, name, ...usageTotals(totals) };
}

function usageDto({ quota, period, report, errors }: PersonalModelUsage): DshPersonalUsage {
  const { start, end, nextResetAt, timeZone }: BudgetPeriod = period;
  return {
    quota: quota && { budget: quota.budget, configuredBudget: quota.configuredBudget, used: quota.used,
      remaining: quota.remaining, paused: quota.paused, resetCount: quota.resetCount,
      nextResetAt: quota.nextResetAt, syncError: quota.syncError ? "模型额度同步失败，请稍后重试。" : null },
    period: { start, end, nextResetAt, timeZone },
    report: report && { from: report.from, to: report.to, updatedAt: report.updatedAt, totals: usageTotals(report.totals),
      models: report.models.map(usageBucket), organizations: report.organizations.map(usageBucket) },
    errors: { quota: errors.quota, report: errors.report },
  };
}

/** Resolves a browser request against the current scope and explicitly projects its public fields. */
export function createResourceViewerService({ identity, models, skills, mcp, agents }: DshViewerSources) {
  async function modelReleases(scope: ResourceScope): Promise<Release[]> {
    return (await models.workspaceCatalog(scope)).map(model => ({
      kind: "model", model, current: true,
      item: { resource: { id: model.id, name: model.name, key: model.alias },
        version: { id: model.versionId, number: model.revision, definition: undefined } },
    }));
  }

  async function inventory(scope: ResourceScope) {
    const [models, currentSkills, currentMcp, roster] = await Promise.all([
      modelReleases(scope), skills.current(scope), mcp.current(scope), agents.roster(scope),
    ]);
    return groupReleases([...models, ...dependencyReleases("skill", currentSkills, true),
      ...dependencyReleases("mcp", currentMcp, true), ...rosterReleases(roster)]);
  }

  async function refreshedReleases(scope: ResourceScope, selected: Release) {
    const { kind, current } = selected;
    // The complete inventory can wait on unrelated sources. Recheck the selected version last.
    if (kind === "agent") return rosterReleases(await agents.roster(scope));
    if (kind === "model") return modelReleases(scope);
    const source = kind === "skill" ? skills : mcp;
    const readDirect = async () => dependencyReleases(kind, await source.current(scope), true);
    const readPinned = async () => rosterReleases(await agents.roster(scope));
    if (current) {
      const pinned = await readPinned();
      return [...await readDirect(), ...pinned];
    }
    const direct = await readDirect();
    return [...direct, ...await readPinned()];
  }

  return {
    async authorize({ actor, scope }: DshViewerContext) {
      if ((await identity.directory.member(scope))?.userId !== actor.userId)
        throw new PublicationError(403, "当前工作台身份已失效");
    },
    async account({ actor, scope }: DshViewerContext): Promise<DshWorkbenchAccount> {
      const account = await identity.directory.account(actor.userId);
      const org = organization(account, scope);
      if (!account || !org) throw new PublicationError(403, "当前工作台身份已失效");
      return { name: account.name, email: account.email, organizationName: org.name };
    },
    async catalog({ actor, scope, workspaceId }: DshViewerContext, startedAt: number): Promise<DshResourceCatalog> {
      const [account, catalog] = await Promise.all([identity.directory.account(actor.userId), inventory(scope)]);
      const org = organization(account, scope);
      if (!account || !org) throw new PublicationError(403, "当前工作台身份已失效");
      const leaseMs = 30_000;
      if (Date.now() - startedAt >= leaseMs) throw new PublicationError(503, "资源目录读取超时，请重试");
      const resources = Array.from(catalog.values(), releases => resourceSummary(releases))
        .sort((a, b) => kinds[a.kind] - kinds[b.kind] || a.key.localeCompare(b.key) || a.id.localeCompare(b.id));
      return { context: { workspaceId, organizationId: org.id, organizationName: org.name, accountName: account.name },
        leaseMs, updatedAt: new Date(startedAt).toISOString(), resources };
    },
    async usage(actor: Actor) { return usageDto(await models.personalUsage(actor)); },
    async detail(scope: ResourceScope, id: string, versionId: string) {
      const match = (await inventory(scope)).get(id)?.find(release => release.item.version.id === versionId);
      const missing = () => new PublicationError(404, "找不到当前可查看的资源版本");
      if (!match) throw missing();
      const fresh = (await refreshedReleases(scope, match)).filter(row => row.kind === match.kind && row.item.resource.id === id);
      const sameVersion = (row: Release) => row.item.version.id === versionId && row.item.version.number === match.item.version.number;
      if (!fresh.some(row => sameVersion(row) && (row.kind === "agent" || row.current === match.current))) throw missing();
      const releases = groupReleases(fresh).get(id);
      const selected = releases?.find(sameVersion);
      if (!releases || !selected) throw missing();
      return resourceDetail(releases, selected);
    },
    async preview(scope: ResourceScope, id: string, versionId: string, path: string) {
      const file = await skills.previewVersion(scope, id, versionId, path);
      return { path: file.path, size: file.size, text: file.text, reason: file.reason };
    },
  };
}
