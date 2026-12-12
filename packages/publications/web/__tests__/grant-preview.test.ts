import { expect, test } from "bun:test";
import { grantChanges } from "../grant-policy";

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
