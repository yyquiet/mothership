import { expect, test } from "bun:test";
import { isScopeReduction, lostOrganizationIds } from "../../../packages/publications/web/grant-policy";

test("reducing all-organizations access requires confirmation even when all current organizations remain selected", () => {
  expect(isScopeReduction(null, ["engineering", "product"])).toBe(true);
  expect(lostOrganizationIds(null, ["engineering", "product"], ["engineering", "product"])).toEqual([]);
  expect(isScopeReduction(null, [])).toBe(true);
});

test("grant changes distinguish lost organizations from scope expansions and equivalent selections", () => {
  expect(lostOrganizationIds(null, ["engineering"], ["engineering", "product", "support"])).toEqual(["product", "support"]);
  expect(lostOrganizationIds(["engineering", "product"], ["engineering"], ["engineering", "product"])).toEqual(["product"]);
  expect(isScopeReduction(["engineering", "product"], ["engineering"])).toBe(true);
  expect(isScopeReduction(["engineering"], [])).toBe(true);
  expect(isScopeReduction(["engineering"], null)).toBe(false);
  expect(isScopeReduction(["engineering"], ["product", "engineering"])).toBe(false);
  expect(isScopeReduction(["product", "engineering"], ["engineering", "product"])).toBe(false);
  expect(isScopeReduction([], ["engineering"])).toBe(false);
  expect(isScopeReduction([], [])).toBe(false);
});
