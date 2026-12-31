import { pluginWarnings } from "../localization";
import { expect, test } from "bun:test";
import type { BrowserApi } from "@mothership/ui";
import type { PluginDefinition, PluginSubmission } from "../../contracts";
import { canReviewSubmission, pluginAdminApi, type PluginEntry } from "../resource";
import { currentLanguage, failureMessage, selectLanguage } from "@mothership/ui/i18n";

const submissionId = "2dd465cd-179a-4912-8619-1a0dcdfb4b56";
const resourceId = "4d6661ff-dccf-460b-aaf0-39fcbb407c06";
const versionId = "c0c73925-16b8-4541-ae96-45e6e6a69532";
const operationId = "713d85a4-26aa-47b7-b870-2b4c009f0133";
const sha256 = "a12345678901234567890123456789012345678901234567890123456789012345";
const definition: PluginDefinition = {
  format: 1, artifactId: "742a3def-0c67-413c-aef1-1fb21ecd849f", packageName: "@team/weekly", packageVersion: "2.0.0",
  sha256, size: 24, dshRange: "^0.2.2", description: "Weekly reports", files: [], bundledDependencies: [], dependencies: [],
};
const submission: PluginSubmission = {
  id: submissionId, resourceId, artifactId: definition.artifactId, name: "Weekly", packageName: definition.packageName,
  packageVersion: definition.packageVersion, notes: "New export", definition, authorId: "252483cd-fbc0-498f-8071-121efbd39b3a",
  source: { kind: "managed-dsh", organizationId: "eb557fc5-2421-4475-aa6c-982ab910054e", workspaceId: "73060f5a-e950-4b42-ba44-84acfded7a8e" },
  submittedAt: "2026-12-03T08:00:00Z", revision: 3, status: "pending", reason: null, publishedVersionId: null,
};
const version = { id: versionId, resourceId, number: 1, name: "Weekly", definition, notes: "First release", publishedAt: "2026-12-04T08:00:00Z", withdrawnAt: null };
const entry: PluginEntry = {
  id: resourceId, kind: "plugin", key: submissionId, name: "Weekly", enabled: true, organizationIds: null, revision: 7,
  currentVersionId: versionId, updatedAt: "2026-12-04T08:00:00Z", draft: null, versions: [version],
};

function transport(responses: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const api: BrowserApi = Object.assign(async <T>(path: string, method = "GET", body?: unknown) => {
    calls.push([method, path, body]);
    const response = responses[`${method} ${path}`];
    if (response instanceof Error) throw response;
    if (response === undefined) throw new Error(`Unexpected request ${method} ${path}`);
    return response as T;
  }, { receipt: async <T>(path: string, method?: string, body?: unknown) =>
    ({ data: await api<T>(path, method, body), requestId: "review-trace" }),
  page: async () => { throw new Error("Unexpected paginated request"); }, raw: async (path: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", path, undefined]);
    return new Response("data");
  } });
  return { api, calls };
}

test("a failed pin blocks only approval and rerenders the original review without another request", async () => {
  const failure = { status: 422, code: "PLUGIN_DEPENDENCY_UNAVAILABLE", message: "固定依赖版本不可用" };
  const { api, calls } = transport({ [`GET /api/plugins/submissions/${submissionId}`]: { ...submission, resourceId: null, dependencyFailure: failure } });
  const review = await pluginAdminApi(api).review(submissionId);
  expect(review.requestId).toBe("review-trace");
  expect(canReviewSubmission(review.submission, "approve")).toBe(false);
  expect(canReviewSubmission(review.submission, "reject")).toBe(true);
  expect(canReviewSubmission({ ...submission, dependencyWarnings: ["gap"] }, "approve")).toBe(true);
  expect(canReviewSubmission({ ...submission, status: "withdrawn" }, "reject")).toBe(false);
  const before = currentLanguage();
  try {
    selectLanguage("en-US");
    expect(failureMessage(review.submission.dependencyFailure!)).toContain("Pinned dependency");
    selectLanguage("zh-CN");
    expect(failureMessage(review.submission.dependencyFailure!)).toContain("依赖");
    expect(calls).toHaveLength(1);
  } finally { selectLanguage(before); }
});

test("reads published and pending lists from their distinct administrative endpoints", async () => {
  const { api, calls } = transport({ "GET /api/plugins": [entry], "GET /api/plugins/submissions": [submission] });
  const plugins = pluginAdminApi(api);
  expect(await plugins.entries()).toEqual([entry]);
  expect(await plugins.submissions()).toEqual([submission]);
  expect(calls).toEqual([["GET", "/api/plugins", undefined], ["GET", "/api/plugins/submissions", undefined]]);
});

test("reads current resource revision for an update and pins the reviewed inputs across retries", async () => {
  const url = `/api/plugins/submissions/${submissionId}`;
  const { api, calls } = transport({ [`GET ${url}`]: submission, [`GET /api/plugins/${resourceId}`]: entry, [`POST ${url}/approve`]: version });
  const plugins = pluginAdminApi(api);
  const review = await plugins.review(submissionId);
  await plugins.approve(review, operationId);
  await plugins.approve(review, operationId);
  const expected = { submissionId, submissionRevision: 3, resourceRevision: 7, artifactSha256: sha256, operationId };
  expect(calls).toEqual([["GET", url, undefined], ["GET", `/api/plugins/${resourceId}`, undefined],
    ["POST", `${url}/approve`, expected], ["POST", `${url}/approve`, expected]]);
});

test("first publication pins a null resource revision without fetching a resource", async () => {
  const url = `/api/plugins/submissions/${submissionId}`;
  const { api, calls } = transport({ [`GET ${url}`]: { ...submission, resourceId: null }, [`POST ${url}/approve`]: version });
  const plugins = pluginAdminApi(api);
  await plugins.approve(await plugins.review(submissionId), operationId);
  expect(calls).toEqual([["GET", url, undefined], ["POST", `${url}/approve`,
    { submissionId, submissionRevision: 3, resourceRevision: null, artifactSha256: sha256, operationId }]]);
});

test("rejection preserves the application error, revision, reason and operation ID", async () => {
  const url = `/api/plugins/submissions/${submissionId}/reject`;
  const error = Object.assign(new Error("请求失败 (409)"), { status: 409, code: "SUBMISSION_CHANGED" });
  const { api, calls } = transport({ [`POST ${url}`]: error });
  const plugins = pluginAdminApi(api);
  await expect(plugins.reject(submission, "  补充依赖说明  ", operationId)).rejects.toBe(error);
  expect(calls).toEqual([["POST", url, { submissionRevision: 3, reason: "补充依赖说明", operationId }]]);
});

test("preview encodes an exact manifest path on both immutable file endpoints", async () => {
  const path = "dist/文档 #1&%.md";
  const query = "?path=dist%2F%E6%96%87%E6%A1%A3%20%231%26%25.md";
  const preview = { path, size: 15, text: "<script>bad()", sha256 };
  const pending = `/api/plugins/submissions/${submissionId}/file${query}`;
  const published = `/api/plugins/${resourceId}/versions/${versionId}/file${query}`;
  const { api, calls } = transport({ [`GET ${pending}`]: preview, [`GET ${published}`]: preview });
  const plugins = pluginAdminApi(api);
  expect(await plugins.file({ submissionId }, path)).toEqual(preview);
  expect(await plugins.file({ resourceId, versionId }, path)).toEqual(preview);
  expect(await (await plugins.download({ resourceId, versionId }, path)).text()).toBe("data");
  expect(calls).toEqual([["GET", pending, undefined], ["GET", published, undefined], ["GET", `${published}&download=1`, undefined]]);
});

test("availability changes submit the confirmed resource revision and exact version target", async () => {
  const path = `/api/plugins/${resourceId}`;
  const versionPath = `${path}/versions/${versionId}`;
  const conflict = Object.assign(new Error("资源已变更"), { status: 409 });
  const { api, calls } = transport({ [`PATCH ${path}/force-install`]: entry, [`PATCH ${path}/enabled`]: entry, [`DELETE ${versionPath}`]: conflict,
    [`POST ${versionPath}/restore`]: version });
  const plugins = pluginAdminApi(api);
  await plugins.setForceInstall(entry, true);
  await plugins.changeAvailability(entry, { type: "enable" });
  await plugins.changeAvailability(entry, { type: "disable" });
  await expect(plugins.changeAvailability(entry, { type: "withdraw", version })).rejects.toBe(conflict);
  await plugins.changeAvailability(entry, { type: "restore", version });
  expect(calls).toEqual([
    ["PATCH", `${path}/force-install`, { forceInstall: true, revision: 7 }],
    ["PATCH", `${path}/enabled`, { enabled: true, revision: 7 }],
    ["PATCH", `${path}/enabled`, { enabled: false, revision: 7 }],
    ["DELETE", versionPath, { revision: 7 }],
    ["POST", `${versionPath}/restore`, { revision: 7 }],
  ]);
});

test("console upload sends only one multipart file and publishes the pinned preview without submitting for review", async () => {
  const path = "/api/plugins/uploads";
  const preview = { id: definition.artifactId, definition, name: entry.name, current: null, dependencyWarnings: [], expiresAt: "2026-12-03T08:30:00Z" };
  const release = path + "/" + preview.id + "/publish";
  const { api, calls } = transport({ ["POST " + path]: preview, ["POST " + release]: version });
  const plugins = pluginAdminApi(api);
  const file = new File(["test-content"], "weekly.tgz");
  const result = await plugins.upload(file);
  const input = { operationId, artifactSha256: result.definition.sha256, resourceRevision: null, name: "Weekly", notes: "First release" };
  expect(await plugins.publishUpload(result.id, input)).toEqual(version);
  expect(calls).toHaveLength(2);
  const body = calls[0][2] as FormData;
  expect(body).toBeInstanceOf(FormData);
  expect(Array.from(body.keys())).toEqual(["file"]);
  expect((body.get("file") as File).name).toBe(file.name);
  expect(await (body.get("file") as File).text()).toBe("test-content");
  expect(calls[1]).toEqual(["POST", release, input]);
});

test("approval warnings switch language in place and retain text-only records", async () => {
  const advisory = { ...submission, dependencyWarnings: ["direct", "agent", "legacy"],
    dependencyGaps: [{ kind: "skill", versionId }, { name: "指南", number: 3 }, null] };
  const { api, calls } = transport({ [`GET /api/plugins/submissions/${submissionId}`]: { ...advisory, resourceId: null } });
  const review = await pluginAdminApi(api).review(submissionId);
  const before = currentLanguage();
  try {
    selectLanguage("en-US");
    const en = pluginWarnings(review.submission)!;
    expect(en[0]).toContain(versionId);
    expect(en[1]).toContain("指南 · v3");
    expect(en.slice(0, 2).every(text => text.includes("lack access"))).toBe(true);
    selectLanguage("zh-CN");
    const zh = pluginWarnings(review.submission)!;
    expect(zh.slice(0, 2).every(text => text.includes("未覆盖"))).toBe(true);
    expect([en[2], zh[2]]).toEqual(["legacy", "legacy"]);
    expect(pluginWarnings({ dependencyWarnings: ["original"] })).toEqual(["original"]);
    expect(canReviewSubmission(review.submission, "approve")).toBe(true);
    expect(calls).toHaveLength(1);
  } finally { selectLanguage(before); }
});
