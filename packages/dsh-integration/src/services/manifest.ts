import type { createAgentsModule } from "@mothership/agents";
import type { createMcpModule } from "@mothership/mcp";
import type { createModelsModule } from "@mothership/models";
import type { createSkillsModule } from "@mothership/skills";
import type { ResourceScope } from "@mothership/publications";

export type ManifestSources = {
  models: Pick<ReturnType<typeof createModelsModule>, "current"> & Partial<Pick<ReturnType<typeof createModelsModule>, "runtime">>;
  skills: Pick<ReturnType<typeof createSkillsModule>, "current">;
  mcp: Pick<ReturnType<typeof createMcpModule>, "current">;
  agents: Pick<ReturnType<typeof createAgentsModule>, "roster">;
};

type Built<T> = T extends { resource: { key: string; name: string }; version: { id: string; number: number; definition: infer D } }
  ? { id: string; key: string; name: string; number: number; definition: D } : never;
function record<D>({ resource, version }: { resource: { key: string; name: string }; version: { id: string; number: number; definition: D } }) {
  return { id: version.id, key: resource.key, name: resource.name, number: version.number, definition: version.definition };
}
function unique<T extends { id: string }>(rows: T[]) {
  return [...new Map(rows.map((item) => [item.id, item])).values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Compiles granted resources with only the authenticated workspace's restricted model credential. */
export function createManifestService({ models, skills, mcp, agents }: ManifestSources) {
  return async (scope: ResourceScope, request?: Request) => {
    const [modelList, skillList, mcpList, roster] = await Promise.all([
      models.current(scope), skills.current(scope), mcp.current(scope), agents.roster(scope),
    ]);
    const model = ({ definition: { contextWindow }, ...row }: Built<(typeof modelList)[number]>) => ({ ...row, contextWindow });
    const remote = ({ definition: _private, ...row }: Built<(typeof mcpList)[number]>) => row;
    const modelRows = unique([...modelList, ...roster.map((entry) => entry.model)].map(record).map(model));
    const credential = request && modelRows.length && models.runtime ? (await models.runtime(scope, request)).key : undefined;
    return {
      format: 1,
      defaultModel: [...modelList].sort((a, b) => a.resource.key.localeCompare(b.resource.key, "en"))[0]?.version.id ?? null,
      models: modelRows.map((row) => credential === undefined ? row : { ...row, credential }),
      skills: unique([...skillList, ...roster.flatMap((entry) => entry.skills)].map(record)),
      mcp: unique(mcpList.map(record).map(remote)),
      agents: roster.map((item) => ({
        ...record(item),
        current: item.current,
        mcp: item.mcp.map(record).map(remote),
      })),
    };
  };
}
