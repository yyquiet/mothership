import { expect, test } from "bun:test";
import { canConfirmAgentImpact } from "../impact";

test("destructive confirmations wait for a fresh completed impact preview", () => {
  expect(canConfirmAgentImpact(true, { isSuccess: false, fetchStatus: "fetching" })).toBe(false);
  expect(canConfirmAgentImpact(true, { isSuccess: false, fetchStatus: "idle" })).toBe(false);
  expect(canConfirmAgentImpact(true, { isSuccess: true, fetchStatus: "fetching" })).toBe(false);
  expect(canConfirmAgentImpact(true, { isSuccess: true, fetchStatus: "paused" })).toBe(false);
  expect(canConfirmAgentImpact(true, { isSuccess: true, fetchStatus: "idle" })).toBe(true);
  expect(canConfirmAgentImpact(false, { isSuccess: false, fetchStatus: "idle" })).toBe(true);
});
