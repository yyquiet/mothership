import { expect, test } from "bun:test";
import { matchesWorkspaceStatus, workspaceStatusFilters, workspaceStatusTone, type Workspace, type WorkspaceStatusFilter } from "../types";

test("workspace status filters include both the transition and pending work without conflicting states", () => {
  const nonAll = workspaceStatusFilters.filter((filter): filter is Exclude<WorkspaceStatusFilter, "all"> => filter !== "all");
  function matches(overrides: Partial<Workspace>) {
    const workspace = { state: "stopped", operation: null, retained: false, expiresAt: null, error: null, ...overrides } as Workspace;
    expect(matchesWorkspaceStatus(workspace, "all")).toBe(true);
    return nonAll.filter(filter => matchesWorkspaceStatus(workspace, filter));
  }
  expect(matches({ state: "assigned", operation: null })).toEqual(["assigned"]);
  expect(matches({ state: "failed", operation: null })).toEqual(["failed"]);
  expect(matches({ state: "starting", operation: "start" })).toEqual(["starting", "pending"]);
  expect(matches({ state: "stopping", operation: "stop" })).toEqual(["stopping", "pending"]);
  expect(matches({ state: "ready", operation: "stop" })).toEqual(["stopping", "pending"]);
  expect(matches({ state: "stopped", operation: "start" })).toEqual(["starting", "pending"]);
  expect(matches({ state: "starting", operation: "stop" })).toEqual(["stopping", "pending"]);
  expect(matches({ state: "ready", operation: "retain" })).toEqual(["stopping", "pending"]);
  expect(matches({ state: "stopped", operation: "start", retained: true })).toEqual(["starting", "pending"]);
  expect(matches({ state: "starting", operation: null })).toEqual(["starting", "pending"]);
  expect(matches({ state: "stopping", operation: null })).toEqual(["stopping", "pending"]);
  expect(matches({ state: "ready", operation: null })).toEqual(["ready"]);
  expect(matches({ state: "stopped", operation: null, retained: true, expiresAt: "2020-01-01T00:00:00Z" })).toEqual(["retained"]);
});

test("workspaceStatusTone aligns failed, transitional, retained, and expired tones with workspaceStatus", () => {
  const tone = (overrides: Partial<Workspace>) => workspaceStatusTone({
    state: "stopped", operation: null, retained: false, expiresAt: null, error: null, ...overrides,
  } as Workspace);
  expect(tone({ state: "failed" })).toBe("error");
  expect(tone({ state: "ready", error: "boom" })).toBe("error");
  expect(tone({ state: "starting" })).toBe("info");
  expect(tone({ state: "stopping" })).toBe("info");
  expect(tone({ state: "ready", operation: "stop" })).toBe("info");
  expect(tone({ state: "stopped", retained: true, expiresAt: "2020-01-01T00:00:00Z" })).toBe("neutral");
  expect(tone({ state: "ready", expiresAt: "2020-01-01T00:00:00Z" })).toBe("warning");
  expect(tone({ state: "ready" })).toBe("success");
});
