import { afterAll, expect, test } from "bun:test";
import { createAgentsModule, type AgentDefinition } from "@mothership/agents";
import { createDshResourceViewer } from "@mothership/dsh-integration";
import { dshResourceViewerPath } from "@mothership/dsh-integration/contracts";
import type { Actor } from "@mothership/identity";
import { createSystemPublications } from "@mothership/publications";
import { createSkillsModule, type SkillDefinition } from "@mothership/skills";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : null;
afterAll(() => database?.client.end());

async function publish<T>(store: ReturnType<typeof createSystemPublications<T>>, actor: Actor, key: string, definition: T, successor?: T) {
  const entry = await store.create(actor, { key, name: key, definition });
  const version = await store.publishDraft(actor, entry.id, entry.revision);
  const current = (await store.get(actor, entry.id))!;
  const granted = await store.setOrganizations(actor, entry.id, null, current.revision);
  if (successor) {
    const draft = await store.saveDraft(actor, entry.id, { name: key, definition: successor, revision: granted.revision });
    await store.publishDraft(actor, entry.id, draft.revision);
  }
  return { id: entry.id, versionId: version.id, revision: granted.revision };
}

async function fixture(db: PostgresJsDatabase) {
  const { identity, actor, scope } = await enterpriseFixture(db);
  const options = { db, identity };
  const skillStore = createSystemPublications<SkillDefinition>({ ...options, kind: "skill" });
  const mcpStore = createSystemPublications({ ...options, kind: "mcp" });
  const agentStore = createSystemPublications<AgentDefinition>({ ...options, kind: "agent" });
  const skill = await publish(skillStore, actor, "guide", { description: "Guide", instructions: "hidden legacy file" },
    { description: "Guide", instructions: "public successor" });
  const mcpDefinition = { configId: crypto.randomUUID(), connection: { transport: "http", url: "https://tools.internal.test",
    description: "hidden tools" }, tools: [] };
  const mcp = await publish(mcpStore, actor, "search", mcpDefinition, { ...mcpDefinition, configId: crypto.randomUUID() });
  const agent = await publish(agentStore, actor, "helper", { description: "Assistant", instructions: "hidden Agent body",
    skills: [skill.versionId], mcp: [mcp.versionId] });

  let dependencyReads = 0;
  let withdrawOnRead = Infinity;
  let afterMcpRead: (() => Promise<void>) | undefined;
  let afterSkillRead: (() => void) | undefined;
  const dependency = { ...mcpStore, async visible(requestScope: typeof scope, versionId: string) {
    const publication = await mcpStore.visible(requestScope, versionId);
    if (++dependencyReads === withdrawOnRead) await agentStore.withdraw(actor, agent.id, agent.versionId, agent.revision);
    await afterMcpRead?.();
    return publication;
  } };
  const skills = createSkillsModule({ ...options, allowRuntimeVersion: (requestScope, versionId): Promise<boolean> => agents.canUseSkillVersion(requestScope, versionId) });
  const agentSkills = { ...skills, async visible(requestScope: typeof scope, versionId: string) {
    const publication = await skills.visible(requestScope, versionId);
    afterSkillRead?.();
    return publication;
  } };
  const agents = createAgentsModule({ ...options, skills: agentSkills, mcp: dependency });
  const viewer = createDshResourceViewer({ identity, models: { workspaceCatalog: async () => [],
    personalUsage: async () => { throw new Error("Unused"); } }, skills, agents, mcp: dependency });
  const member = (await identity.directory.member(scope))!;
  const context = { scope, workbench: { source: "cloud" as const, name: "云端工作台" }, workspaceId: crypto.randomUUID(), actor: { ...actor, userId: member.userId, platformAdmin: false } };
  const show = (kind: "agent" | "skill" | "mcp" | "file", reads: number) => {
    withdrawOnRead = dependencyReads + reads;
    const resource = kind === "agent" ? agent : kind === "mcp" ? mcp : skill;
    const file = kind === "file";
    const path = `${dshResourceViewerPath}/items/${resource.id}${file ? "/file" : ""}?versionId=${resource.versionId}${file ? "&path=SKILL.md" : ""}`;
    return viewer(new Request("https://workspace.example.test" + path), context);
  };
  return {
    show,
    async call() {
      withdrawOnRead = dependencyReads + 1;
      return agents.canUseMcp(scope, agent.versionId, mcp.versionId);
    },
    async rosterWhileSkillWithdraws() {
      const skillRead = Promise.withResolvers<void>();
      afterSkillRead = skillRead.resolve;
      afterMcpRead = async () => {
        await skillRead.promise;
        const current = (await skillStore.get(actor, skill.id))!;
        await skillStore.withdraw(actor, skill.id, skill.versionId, current.revision);
      };
      return agents.roster(scope);
    },
  };
}

for (const kind of ["agent", "skill", "mcp", "file"] as const) {
  test.skipIf(!database)(`workbench rejects ${kind} content when the Agent is withdrawn during final dependency resolution`, async () => {
    if (!database || !url) return;
    await using isolated = await temporaryDatabase(url, database.client);
    const { show } = await fixture(isolated.db);
    expect((await show(kind, Infinity)).status).toBe(200);
    const response = await show(kind, kind === "file" ? 1 : 2);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("hidden");
  });
}

test.skipIf(!database)("an MCP pin stops authorizing calls if its Agent is withdrawn during dependency resolution", async () => {
  if (!database || !url) return;
  await using isolated = await temporaryDatabase(url, database.client);
  expect(await (await fixture(isolated.db)).call()).toBe(false);
});

test.skipIf(!database)("a Skill already read for the roster must still be granted when the final MCP dependency finishes", async () => {
  if (!database || !url) return;
  await using isolated = await temporaryDatabase(url, database.client);
  expect(await (await fixture(isolated.db)).rosterWhileSkillWithdraws()).toEqual([]);
});
