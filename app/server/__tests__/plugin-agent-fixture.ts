import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentsModule } from "@mothership/agents";
import { createSkillsModule } from "@mothership/skills";
import { createPluginsModule } from "@mothership/plugins";
import type { PluginDependency } from "@mothership/plugins/contracts";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createApp } from "../app";
import type { catalogFixture } from "./plugin-catalog-fixture";

/** Creates the Skill archive and pinned Agent through their actual domain HTTP APIs. */
export async function pluginAgentFixture(f: Awaited<ReturnType<typeof catalogFixture>>) {
  const artifactRoot = await mkdtemp(join(tmpdir(), "mothership-plugin-agent-"));
  const dispose = () => rm(artifactRoot, { recursive: true, force: true });
  try {
    const skills = createSkillsModule({ db: f.db, identity: f.identity, artifactRoot, access: async () => f.scope });
    const mcp = f.domains.mcp;
    const agents = createAgentsModule({ db: f.db, identity: f.identity, skills, mcp, knowledge: f.domains.knowledge });
    let workspace = f.workspace;
    let beforeMcp: (() => Promise<void>) | undefined;
    const plugins = createPluginsModule({
      db: f.db,
      identity: f.identity,
      objectStore: null,
      compatibility: pluginCompatibility,
      verifyUploadProof: async () => false,
      resolveRuntime: async () => workspace,
      sources: {
        skill: skills,
        knowledge: f.domains.knowledge,
        agent: {
          publishedVersion: agents.publishedVersion,
          publishedForGrant: agents.publishedForGrant,
          visible: agents.policyVisible,
        },
        mcp: {
          publishedVersion: mcp.publishedVersion,
          visible: async (scope, id) => {
            const run = beforeMcp;
            beforeMcp = undefined;
            await run?.();
            return mcp.visible(scope, id);
          },
        },
      },
    });
    const app = createApp(skills.plugin, agents.plugin, plugins.plugin);
    const call = (path: string, method = "GET", body?: unknown) =>
      f.request(app, path, { method, body, cookie: f.cookie });
    const form = new FormData();
    form.append("paths", JSON.stringify(["guide/SKILL.md"]));
    form.append("files", new File(["---\nname: guide\ndescription: read guide\n---\nRead guide."], "SKILL.md"));
    const inspect = await app.handle(
      new Request("http://localhost/api/skills/inspect", {
        method: "POST",
        body: form,
        headers: { cookie: f.cookie, origin: "http://localhost" },
      }),
    );
    expect(inspect.status).toBe(200);
    const scan = (await inspect.json()).data;
    const imported = await call("/api/skills/import", "POST", {
      uploadId: scan.uploadId,
      selections: [{ id: scan.packages[0].id }],
    });
    const skillId = (await imported.json()).data.results[0].resourceId;
    const skillPath = "/api/skills/" + skillId;
    const revision = async (path: string) => (await (await call(path)).json()).data.revision as number;
    const write = async (path: string, suffix: string, method: string, body: object = {}) =>
      call(path + suffix, method, { ...body, revision: await revision(path) });
    const skillVersion = (await (await write(skillPath, "/publish", "POST")).json()).data.id as string;
    const grantSkill = async (enabled: boolean) => {
      expect(
        (
          await write(skillPath, "/organizations", "PATCH", {
            organizationIds: enabled ? [f.scope.organizationId] : [],
          })
        ).status,
      ).toBe(200);
    };
    await grantSkill(true);
    const created = await call("/api/agents", "POST", {
      key: "guide-agent",
      name: "Guide Agent",
      definition: { description: "Read guide", instructions: "Read", skills: [skillId] },
    });
    expect(created.status).toBe(201);
    const agentId = (await created.json()).data.id,
      agentPath = "/api/agents/" + agentId;
    const agentVersion = (await (await write(agentPath, "/publish", "POST")).json()).data;
    expect(agentVersion.definition.skills).toEqual([skillVersion]);
    expect(
      (await write(agentPath, "/organizations", "PATCH", { organizationIds: [f.scope.organizationId] })).status,
    ).toBe(200);
    const agentPin: PluginDependency = { kind: "agent", resourceId: agentId, versionId: agentVersion.id };
    const approve = async (pins: PluginDependency[]) => {
      const body = await f.pending(pins);
      return call("/api/plugins/submissions/" + body.submissionId + "/approve", "POST", body);
    };
    return {
      agents,
      artifactRoot,
      call,
      write,
      revision,
      grantSkill,
      skillPath,
      skillVersion,
      agentPin,
      approve,
      useWorkspace(scope: typeof f.workspace) { workspace = scope; },
      beforeMcp(run: () => Promise<void>) {
        beforeMcp = run;
      },
      [Symbol.asyncDispose]: dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
