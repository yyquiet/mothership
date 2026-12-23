import type { createAgentsModule } from "@mothership/agents";
import type { createModelsModule } from "@mothership/models";
import type { ResourceScope } from "@mothership/publications";
import { dshExtensionResourcesHeader } from "../../contracts";
import type { DshPreferenceScope } from "../repositories/resource-preferences";
import type { DshResourcePreferences } from "./resource-preferences";

type Published<D = unknown> = {
  resource: { id?: string; key: string; name: string };
  version: { id: string; name?: string; number: number; definition: D };
};

type CurrentResources = { current(scope: ResourceScope): Promise<Published[]> };

/** Read-only resource services used to build the authorized workspace inventory. */
export type ManifestSources = {
  models: Pick<ReturnType<typeof createModelsModule>, "current"> & Partial<Pick<ReturnType<typeof createModelsModule>, "runtime">>;
  skills: CurrentResources;
  mcp: CurrentResources;
  knowledge?: CurrentResources;
  extensionResources?: CurrentResources;
  agents: Pick<ReturnType<typeof createAgentsModule>, "roster">;
  canSubmit?: (scope: ResourceScope) => Promise<boolean>;
  preferences?: Pick<DshResourcePreferences, "list">;
};

function record<D>({ resource, version }: Published<D>) {
  return { id: version.id, key: resource.key, name: version.name ?? resource.name, number: version.number, definition: version.definition };
}

function unique<T extends { id: string }>(rows: T[]) {
  return [...new Map(rows.map((item) => [item.id, item])).values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Compiles the workspace's direct grants and immutable Agent configurations. */
export function createManifestService({ models, skills, mcp, knowledge, extensionResources, agents, preferences, canSubmit }: ManifestSources) {
  return async (workspace: DshPreferenceScope, request?: Request) => {
    const scope = { organizationId: workspace.organizationId, memberId: workspace.memberId };
    const supportsExtensions = request?.headers.get(dshExtensionResourcesHeader) === "1" && !!extensionResources;
    const [modelList, skillList, mcpList, available, knowledgeList, choices, extensionList, submission] = await Promise.all([
      models.current(scope), skills.current(scope), mcp.current(scope), agents.roster(scope), knowledge?.current(scope) ?? [],
      preferences?.list(workspace) ?? new Map(), supportsExtensions ? extensionResources.current(scope) : [], canSubmit?.(scope),
    ]);
    const roster = available.filter(item => supportsExtensions ||
      !(item.version.definition.extensionResources?.length || item.extensionResources?.length));
    const ordinary = (row: Published) => !row.resource.id || choices.get(row.resource.id)?.enabled !== false;
    const ordinarySkills = skillList.filter(ordinary);
    const modelRows = unique(modelList.map(record).map(({ definition: { contextWindow, supportsImages }, ...row }) => ({
      ...row, contextWindow, ...(supportsImages === undefined ? {} : { supportsImages }),
    })));
    const remote = ({ definition: _private, ...row }: ReturnType<typeof record>) => row;
    // Changing the catalog signature makes already-running MCP clients rediscover the official tool set.
    const knowledgeRemote = (row: Published) => ({ ...remote(record(row)), kind: "knowledge" as const, toolsRevision: 2 });
    const extensionRemote = (row: Published) => ({ ...remote(record(row)), kind: "extensionResource" as const });
    const credential = request && modelRows.length && models.runtime ? (await models.runtime(scope, request)).key : undefined;
    return {
      format: 1,
      ...(submission ? { pluginSubmission: true } : {}),
      defaultModel: [...modelList].sort((a, b) => a.resource.key.localeCompare(b.resource.key, "en"))[0]?.version.id ?? null,
      models: modelRows.map((row) => credential === undefined ? row : { ...row, credential }),
      directSkillIds: unique(ordinarySkills.map(record)).map(({ id }) => id),
      // An ordinary preference must never remove an immutable Agent dependency's installed artifact.
      skills: unique([...ordinarySkills, ...roster.flatMap((entry) => entry.skills)].map(record)),
      mcp: unique([...mcpList.filter(ordinary).map(record).map(remote), ...knowledgeList.filter(ordinary).map(knowledgeRemote),
        ...extensionList.filter(ordinary).map(extensionRemote)]),
      agents: roster.map((item) => {
        const { description, instructions, skills = [], mcp = [], knowledge = [], extensionResources = [] } = item.version.definition;
        return {
          ...record(item),
          definition: { description, instructions, skills, mcp, ...(knowledge.length ? { knowledge } : {}),
            ...(extensionResources.length ? { extensionResources } : {}) },
          current: item.current,
          mcp: [...item.mcp.map(record).map(remote), ...(item.knowledge ?? []).map(knowledgeRemote),
            ...(item.extensionResources ?? []).map(extensionRemote)],
        };
      }),
    };
  };
}
