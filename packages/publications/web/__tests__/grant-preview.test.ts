import { expect, test } from "bun:test";
import { grantChanges, organizationGrantLabels } from "../grant-policy";

const current = { organizationIds: ["A", "B"], userIds: ["U"] };

test("revoking either access path leaves the other intact and requires confirmation", () => {
  expect(grantChanges(current, ["A", "B"], [], [])).toMatchObject({ lostUsers: ["U"], lostOrganizations: [], narrowed: true });
  expect(grantChanges(current, [], ["U"], [])).toMatchObject({ lostUsers: [], lostOrganizations: ["A", "B"], narrowed: true });
  expect(grantChanges(current, null, [], [])).toMatchObject({ lostUsers: ["U"], narrowed: true });
});

test("loss of future organization coverage requires confirmation even without a current loss", () => {
  expect(grantChanges({ organizationIds: null }, ["A"], [], ["A"])).toMatchObject({ lostOrganizations: [], lostFuture: true, narrowed: true });
  expect(grantChanges(current, ["B", "A"], ["U"], [])).toMatchObject({ dirty: false, narrowed: false });
  expect(grantChanges(current, null, ["U"], [])).toMatchObject({ dirty: true, narrowed: false });
});

test("preview separates added grants from retained and lost paths", () => {
  expect(grantChanges(current, ["B", "C"], ["V"], ["A", "B", "C"])).toMatchObject({
    addedOrganizations: ["C"], lostOrganizations: ["A"], addedUsers: ["V"], lostUsers: ["U"], gainedFuture: false,
  });
  expect(grantChanges(current, null, ["U"], ["A", "B", "C"])).toMatchObject({
    addedOrganizations: ["C"], lostOrganizations: [], gainedFuture: true, narrowed: false,
  });
});

test("same-name grants stay distinguishable across a replacement, independent of directory ordering", () => {
  const directory = [{ id: "team-A", name: "Research" }, { id: "team-B", name: "Research" }, { id: "team-C", name: "QA" }];
  const labels = organizationGrantLabels(directory);
  const changes = grantChanges({ organizationIds: ["team-A"] }, ["team-B"], [], [...labels.keys()]);
  expect(changes.lostOrganizations.map(id => labels.get(id))).toEqual(["Research · team-A"]);
  expect(changes.addedOrganizations.map(id => labels.get(id))).toEqual(["Research · team-B"]);
  expect(labels.get("team-C")).toBe("QA");
  expect(organizationGrantLabels(directory.reverse())).toEqual(labels);
});
