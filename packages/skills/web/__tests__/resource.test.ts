import { expect, test } from "bun:test";
import { skillBrowserStatuses, skillReferenceCounts, skillRowStatuses, skillVersionFiles, type SkillEntry } from "../resource";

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


test("Skill browsing keeps a withdrawn current version and its legacy files separate from the draft", () => {
  const entry: SkillEntry = {
    id: "skill-id", kind: "skill", key: "review", name: "Review", enabled: false, organizationIds: null, revision: 4,
    currentVersionId: "skill-v2", updatedAt: "", draft: {
      name: "Draft", revision: 3, definition: { name: "draft", format: 1, description: "Draft", digest: "", totalBytes: 5,
        files: [{ path: "draft.txt", size: 5, sha256: "" }] },
    }, versions: [{ id: "skill-v2", resourceId: "skill-id", number: 2, name: "Review", notes: null, publishedAt: "", withdrawnAt: "withdrawn",
      definition: { description: "Published", instructions: "Legacy instructions", files: [{ path: "published.txt", text: "Published" }] } }],
  };
  expect(skillBrowserStatuses(entry).map(({ key }) => key)).toEqual([
    "common.currentVersionWithdrawn", "common.disabled", "common.unpublishedDraftAvailable",
  ]);
  const active = { ...entry, enabled: true, versions: [{ ...entry.versions[0]!, withdrawnAt: null }] };
  expect(skillRowStatuses({ ...active, draft: null })).toEqual([{ key: "common.enabled", tone: "success" }]);
  expect(skillRowStatuses(active).map(({ key }) => key)).toEqual(["common.enabled", "common.unpublishedDraftAvailable"]);
  expect(skillVersionFiles(entry, entry.versions[0]).map(({ path }) => path)).toEqual(["SKILL.md", "published.txt"]);
  expect(skillBrowserStatuses({ ...entry, currentVersionId: null }).map(({ key }) => key)).toEqual(["common.pendingRelease", "common.disabled"]);
});
