import { expect, test } from "bun:test";
import { skillReferenceCounts } from "../resource";

test("counts each Agent version or draft once for every Skill version it pins", () => {
  const agent = { agentId: "agent-1", agentName: "Review", organizationIds: [] };
  const counts = skillReferenceCounts([
    { ...agent, agentVersionId: "1", agentVersionNumber: 1, dependencyVersionIds: ["old", "old"] },
    { ...agent, agentVersionId: "2", agentVersionNumber: 2, dependencyVersionIds: ["old", "current"] },
    { ...agent, agentVersionId: null, agentVersionNumber: null, dependencyVersionIds: ["current"] },
    { ...agent, agentVersionId: "3", agentVersionNumber: 3 },
  ]);
  expect([...counts]).toEqual([["old", 2], ["current", 2]]);
  expect(counts.has("unreferenced")).toBe(false);
});
