import { expect, test } from "bun:test";
import { reviewService } from "../services/review";
import { dependencyPreview, checkDependencies, type PluginDependencies } from "../services/dependencies";
import type { PluginSubmission } from "../../contracts";

const dependency = { kind: "skill", resourceId: "r", versionId: "v" } as const;
const submission = { status: "pending", resourceId: null, definition: { dependencies: [dependency] } } as PluginSubmission;
const actor = {} as Parameters<ReturnType<typeof reviewService>["preview"]>[0];
const deps = {} as Parameters<typeof reviewService>[0];

test("first publication checks unavailable pins and outages without converting either to a grant warning", async () => {
  const sources = { skill: { publishedVersion: async () => null } } as unknown as PluginDependencies;
  const unavailable = await reviewService({ ...deps, sources }).preview(actor, submission);
  expect(unavailable).toMatchObject({ dependencyFailure: { code: "PLUGIN_DEPENDENCY_UNAVAILABLE", status: 422 } });
  expect(unavailable).not.toHaveProperty("dependencyWarnings");
  expect(await reviewService(deps).preview(actor, submission)).toMatchObject({
    dependencyFailure: { code: "DEPENDENCY_SERVICE_UNAVAILABLE", status: 503 },
  });
});

test("a valid pin with an audience gap stays advisory", async () => {
  const sources = { skill: { publishedVersion: async () => ({
    resource: { id: "r", organizationIds: [] }, version: { id: "v" },
  }) } } as unknown as PluginDependencies;
  const context = { actor, organizationIds: ["org"] } as Parameters<typeof checkDependencies>[0];
  expect(await checkDependencies(context, [dependency], sources)).toHaveLength(1);
  expect(await reviewService({ ...deps, sources }).preview(actor, submission)).toEqual(submission);
});

test("direct, transitive and legacy grant gaps stay aligned after deduplication", async () => {
  const sources = {
    skill: { publishedVersion: async () => ({ resource: { id: "r", organizationIds: [] }, version: { id: "v" } }) },
    agent: { publishedForGrant: async () => ({
      resource: { id: "agent", organizationIds: null }, version: { id: "av" },
      dependencyWarnings: ["transitive", "historical"], dependencyGaps: [{ name: "Guide", number: 2 }],
    }) },
  } as unknown as PluginDependencies;
  const context = { actor, organizationIds: ["org"] } as Parameters<typeof checkDependencies>[0];
  const result = await dependencyPreview(context, [dependency, dependency, { kind: "agent", resourceId: "agent", versionId: "av" }], sources);
  expect(result.dependencyWarnings).toEqual([expect.stringContaining("未覆盖"), "transitive", "historical"]);
  expect(result.dependencyGaps).toEqual([{ kind: "skill", versionId: "v" }, { name: "Guide", number: 2 }, null]);
});
