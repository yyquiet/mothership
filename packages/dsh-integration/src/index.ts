import type { createAgentsModule } from "@mothership/agents";
import type { createMcpModule } from "@mothership/mcp";
import type { createModelsModule } from "@mothership/models";
import type { createSkillsModule } from "@mothership/skills";
import type { ResourceAccess } from "@mothership/publications";
import { Elysia } from "elysia";

type Modules = {
  models: Pick<ReturnType<typeof createModelsModule>, "current">;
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

/** Compiles the control plane's active grants into a runtime manifest without upstream URLs or secrets. */
export function createDshIntegration({ access, models, skills, mcp, agents }: Modules & { access: ResourceAccess }) {
  return new Elysia({ name: "mothership.dsh-integration" })
    .get("/api/runtime/manifest", async ({ request, set, status }) => {
      set.headers["Cache-Control"] = "no-store";
      const scope = await access(request);
      if (!scope) return status(403, { error: "Workspace not authorized" });
      const [modelList, skillList, mcpList, roster] = await Promise.all([
        models.current(scope), skills.current(scope), mcp.current(scope), agents.roster(scope),
      ]);
      const model = ({ definition: { contextWindow }, ...row }: Built<(typeof modelList)[number]>) => ({ ...row, contextWindow });
      const remote = ({ definition: _private, ...row }: Built<(typeof mcpList)[number]>) => row;
      return {
        format: 1,
        models: unique([...modelList, ...roster.map((entry) => entry.model)].map(record).map(model)),
        skills: unique([...skillList, ...roster.flatMap((entry) => entry.skills)].map(record)),
        mcp: unique(mcpList.map(record).map(remote)),
        agents: roster.map((item) => ({
          ...record(item),
          current: item.current,
          mcp: item.mcp.map(record).map(remote),
        })),
      };
    });
}
