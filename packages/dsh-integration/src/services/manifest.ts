import type { createAgentsModule } from "@mothership/agents";
import type { createModelsModule } from "@mothership/models";
import type { ResourceScope } from "@mothership/publications";

type Published<D = unknown> = {
  resource: { key: string; name: string };
  version: { id: string; name?: string; number: number; definition: D };
};

type CurrentResources = { current(scope: ResourceScope): Promise<Published[]> };

/** Read-only resource services used to build the authorized workspace inventory. */
export type ManifestSources = {
  models: Pick<ReturnType<typeof createModelsModule>, "current"> & Partial<Pick<ReturnType<typeof createModelsModule>, "runtime">>;
  skills: CurrentResources;
  mcp: CurrentResources;
  knowledge?: CurrentResources;
  agents: Pick<ReturnType<typeof createAgentsModule>, "roster">;
};

function record<D>({ resource, version }: Published<D>) {
  return { id: version.id, key: resource.key, name: version.name ?? resource.name, number: version.number, definition: version.definition };
}

function unique<T extends { id: string }>(rows: T[]) {
  return [...new Map(rows.map((item) => [item.id, item])).values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Compiles the workspace's direct grants and immutable Agent configurations. */
export function createManifestService({ models, skills, mcp, knowledge, agents }: ManifestSources) {
  return async (scope: ResourceScope, request?: Request) => {
    const [modelList, skillList, mcpList, roster, knowledgeList] = await Promise.all([
      models.current(scope), skills.current(scope), mcp.current(scope), agents.roster(scope), knowledge?.current(scope) ?? [],
    ]);
    const modelRows = unique(modelList.map(record).map(({ definition: { contextWindow }, ...row }) => ({ ...row, contextWindow })));
    const remote = ({ definition: _private, ...row }: ReturnType<typeof record>) => row;
    // Changing the catalog signature makes already-running MCP clients rediscover the official tool set.
    const knowledgeRemote = (row: Published) => ({ ...remote(record(row)), kind: "knowledge" as const, toolsRevision: 2 });
    const credential = request && modelRows.length && models.runtime ? (await models.runtime(scope, request)).key : undefined;
    return {
      format: 1,
      defaultModel: [...modelList].sort((a, b) => a.resource.key.localeCompare(b.resource.key, "en"))[0]?.version.id ?? null,
      models: modelRows.map((row) => credential === undefined ? row : { ...row, credential }),
      directSkillIds: unique(skillList.map(record)).map(({ id }) => id),
      skills: unique([...skillList, ...roster.flatMap((entry) => entry.skills)].map(record)),
      mcp: unique([...mcpList.map(record).map(remote), ...knowledgeList.map(knowledgeRemote)]),
      agents: roster.map((item) => {
        const { description, instructions, skills = [], mcp = [], knowledge = [] } = item.version.definition;
        return {
          ...record(item),
          definition: { description, instructions, skills, mcp, ...(knowledge.length ? { knowledge } : {}) },
          current: item.current,
          mcp: [...item.mcp.map(record).map(remote), ...(item.knowledge ?? []).map(knowledgeRemote)],
        };
      }),
    };
  };
}
