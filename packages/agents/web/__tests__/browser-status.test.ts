import { expect, test } from "bun:test";
import { agentBrowserStatuses, agentRowStatuses } from "../details";
import type { DependencyResource } from "../dependencies";
import type { AgentEntry } from "../editor";

const definition = { description: "Review changes", instructions: "Check the diff", skills: ["pinned-skill"] };
const published: AgentEntry = {
  id: "agent-id", kind: "agent", key: "review", name: "Review", enabled: false, organizationIds: ["org"], revision: 3,
  currentVersionId: "agent-v1", updatedAt: "", draft: {
    name: "Draft", revision: 2, definition: { ...definition, skills: [], pins: { skills: {}, mcp: {} } },
  }, versions: [{ id: "agent-v1", resourceId: "agent-id", number: 1, name: "Review", definition, notes: null, publishedAt: "", withdrawnAt: "withdrawn" }],
};

test("Agent status uses the withdrawn current publication's exact pins even when a draft exists", () => {
  expect(agentBrowserStatuses(published, {}).map(({ key }) => key)).toEqual([
    "common.currentVersionWithdrawn", "common.disabled", "common.unpublishedDraftAvailable", "agents.dependenciesUnverified",
  ]);
  expect(agentBrowserStatuses(published, { skills: [] }).map(({ key }) => key)).toEqual([
    "common.currentVersionWithdrawn", "common.disabled", "common.unpublishedDraftAvailable", "agents.dependencyUnavailable",
  ]);
});


test("Agent row condenses a healthy release while preserving dependency and draft warnings", () => {
  const active = { ...published, enabled: true, draft: null, versions: [{ ...published.versions[0]!, withdrawnAt: null }] };
  const pinned = { id: "skill", name: "Skill", enabled: true, currentVersionId: "pinned-skill", organizationIds: ["org"],
    versions: [{ id: "pinned-skill", number: 1, withdrawnAt: null }] };
  const catalog = { skills: [pinned] };
  expect(agentRowStatuses(active, catalog)).toEqual([{ key: "common.enabled", tone: "success" }]);
  expect(agentRowStatuses({ ...active, draft: published.draft }, {}).map(({ key }) => key)).toEqual([
    "common.enabled", "common.unpublishedDraftAvailable", "agents.dependenciesUnverified",
  ]);
  const personal = { ...active, organizationIds: [], userIds: ["user"] };
  const statuses = (dependency: DependencyResource) =>
    agentRowStatuses(personal, { skills: [dependency] }).map(({ key }) => key);
  expect(statuses(pinned)).toContain("agents.dependencyUnavailable");
  expect(statuses({ ...pinned, userIds: ["user"] })).not.toContain("agents.dependencyUnavailable");
  expect(statuses({ ...pinned, organizationIds: null })).not.toContain("agents.dependencyUnavailable");
  const updatedCatalog = { skills: [{ ...pinned, currentVersionId: "skill-v2", versions: [...pinned.versions, { id: "skill-v2", number: 2, withdrawnAt: null }] }] };
  expect(agentRowStatuses(active, updatedCatalog).map(({ key }) => key)).toEqual(["common.enabled", "agents.updatesAvailable"]);
});
