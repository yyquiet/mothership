import { expect, test } from "bun:test";
import { createManifestService } from "../services/manifest";

const scope = { organizationId: "organization", memberId: "member" };
const row = <K extends string>(id: K, versionId: string = id) => ({ resource: { id, key: id, name: id, kind: id,
  organizationId: scope.organizationId, enabled: true, organizationIds: null, revision: 1,
  currentVersionId: versionId, updatedAt: new Date() },
  version: { id: versionId, resourceId: id, name: id, number: 1, notes: null, publishedAt: new Date(), withdrawnAt: null,
    definition: { alias: id, contextWindow: 1024 } } });

test("ordinary resource preferences do not remove Agent pins, models, or the authorized source catalog", async () => {
  const skill = row("skill", "skill-current"), oldSkill = row("skill", "skill-pinned");
  const mcp = row("mcp"), library = row("knowledge");
  const agent = { ...row("agent"), current: true, skills: [oldSkill], mcp: [mcp], knowledge: [library],
    version: { ...row("agent").version, definition: { description: "", instructions: "", skills: ["skill-pinned"], mcp: ["mcp"], knowledge: ["knowledge"] } } };
  const manifest = createManifestService({ models: { current: async () => [row("model")] },
    skills: { current: async () => [skill] }, mcp: { current: async () => [mcp] }, knowledge: { current: async () => [library] },
    agents: { roster: async () => [agent] },
    preferences: { list: async () => new Map(["skill", "mcp", "knowledge"].map(id => [id, { enabled: false, revision: 1 }])) },
  });
  const result = await manifest({ ...scope, workspaceSource: "cloud", workspaceId: "workspace" });
  expect(result.models).toHaveLength(1);
  expect(result.directSkillIds).toEqual([]);
  expect(result.mcp).toEqual([]);
  expect(result.skills.map(item => item.id)).toEqual(["skill-pinned"]);
  expect(result.agents[0]).toMatchObject({ definition: { skills: ["skill-pinned"], mcp: ["mcp"], knowledge: ["knowledge"] },
    mcp: [{ id: "mcp" }, { id: "knowledge", kind: "knowledge" }] });
});

test("creator submission tools require the current workspace member's submission capability", async () => {
  let allowed = true;
  const current = async () => [];
  const manifest = createManifestService({
    models: { current }, skills: { current }, mcp: { current }, agents: { roster: current },
    canSubmit: async member => member.memberId === scope.memberId && allowed,
  });
  const workspace = { ...scope, workspaceSource: "local" as const, workspaceId: "device" };
  expect((await manifest(workspace)).pluginSubmission).toBe(true);
  allowed = false;
  expect((await manifest(workspace)).pluginSubmission).toBeUndefined();
});
