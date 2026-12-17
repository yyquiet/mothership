import { expect, test } from "bun:test";
import { createAgentDependencyRules } from "../services/dependencies";
import { createAgentGrantReader, createAgentRuntime, type AgentStore } from "../services/agents";

const scope = { organizationId: "org", memberId: "member" };
const skill = { resource: { id: "skill", key: "guide", name: "Guide", organizationIds: null },
  version: { id: "skill-version", number: 1, definition: { name: "guide" } } };

function agent(name: string, mcp: string): NonNullable<Awaited<ReturnType<AgentStore["visible"]>>> {
  const id = `agent-${name}`, versionId = `version-${name}`, at = new Date(0);
  return {
    resource: { id, kind: "agent", key: name, name, enabled: true, organizationIds: null, revision: 1, currentVersionId: versionId, updatedAt: at },
    version: { id: versionId, resourceId: id, name, number: 1, definition: { description: name, instructions: name,
      skills: [skill.version.id], mcp: [mcp] }, notes: null, publishedAt: at, withdrawnAt: null },
  };
}

function mcp(id: string) {
  return { resource: { id: `resource-${id}`, key: id, name: id, organizationIds: null },
    version: { id, number: 1, definition: {} } };
}

function fixture() {
  const primary = agent("primary", "fast"), secondary = agent("secondary", "slow");
  const fast = mcp("fast"), slow = mcp("slow");
  const blocked = Promise.withResolvers<void>(), release = Promise.withResolvers<ReturnType<typeof mcp> | null>();
  let primaryVisible = true;
  const activeAgents = () => primaryVisible ? [primary, secondary] : [secondary];
  const calls: string[][] = [];
  const store = {
    visible: async (_scope: typeof scope, id: string) => activeAgents().find(row => row.version.id === id) ?? null,
    publishedTo: async () => activeAgents(),
    async authorizedVersions(_scope: typeof scope, ids: readonly string[]) {
      calls.push([...ids]);
      return [
        ...activeAgents().map(row => ({ versionId: row.version.id, resourceId: row.resource.id, kind: "agent" as const,
          currentVersionId: row === secondary ? "version-secondary-new" : row.version.id })),
        ...([["skill", skill], ["mcp", fast], ["mcp", slow]] as const).map(([kind, row]) =>
          ({ versionId: row.version.id, resourceId: row.resource.id, kind, currentVersionId: row.version.id })),
      ].filter(row => ids.includes(row.versionId));
    },
  };
  const admin = { currentVersion: async () => null, publishedVersion: async () => null, list: async () => [] };
  const agents = createAgentRuntime({
    skills: { ...admin, visible: async () => skill },
    mcp: { ...admin, visible: async (_scope, id) => {
      if (id === fast.version.id) return fast;
      blocked.resolve();
      return release.promise;
    } },
  }, store);
  async function withdrawAfterFirstResolution(second: ReturnType<typeof mcp> | null) {
    await blocked.promise;
    // Resolve all settled candidate microtasks while the other dependency remains pending.
    await new Promise<void>(resolve => setImmediate(resolve));
    primaryVisible = false;
    release.resolve(second);
  }
  return { agents, primary, secondary, fast, slow, calls, withdrawAfterFirstResolution };
}

test("roster checks all resolved Agent versions and pins in a single final snapshot", async () => {
  const { agents, primary, secondary, fast, slow, calls, withdrawAfterFirstResolution } = fixture();
  const roster = agents.roster(scope);
  await withdrawAfterFirstResolution(slow);
  expect((await roster).map(row => ({ versionId: row.version.id, current: row.current }))).toEqual([
    { versionId: secondary.version.id, current: false },
  ]);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.sort()).toEqual([primary.version.id, secondary.version.id, skill.version.id, fast.version.id, slow.version.id].sort());
});

test("a settled candidate that becomes withdrawn cannot authorize a historical Skill while another candidate is pending", async () => {
  const { agents, withdrawAfterFirstResolution } = fixture();
  const permitted = agents.canUseSkillVersion(scope, skill.version.id);
  await withdrawAfterFirstResolution(null);
  expect(await permitted).toBe(false);
});

test("the Agent grant reader retains public version labels alongside legacy advisory text", async () => {
  const rules = createAgentDependencyRules({
    skills: { publishedVersion: async () => ({ ...skill, resource: { ...skill.resource, organizationIds: [] } }) },
    mcp: { publishedVersion: async () => mcp("fast") },
  } as unknown as Parameters<typeof createAgentDependencyRules>[0]);
  const read = createAgentGrantReader({ publishedVersion: async () => agent("primary", "fast") } as unknown as AgentStore, rules);
  const result = await read("version-primary", { organizationIds: ["org"] } as Parameters<typeof read>[1]);
  expect(result?.dependencyGaps).toEqual([{ name: "Guide", number: 1 }]);
  expect(result?.dependencyWarnings).toEqual([expect.stringContaining("Guide · v1")]);
});
