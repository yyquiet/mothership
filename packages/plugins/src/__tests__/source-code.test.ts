import { expect, test } from "bun:test";

const api = await import("../../source-code").catch(() => ({} as any));
const source = (patch = {}) => ({ projectId: "installed/@team/helper", packageName: "@team/helper",
  repository: "https://git.example.com/team/helpers.git", directory: ".", commit: "a".repeat(40),
  branch: "main", remote: "origin/main", git: "available" as const, worktree: "clean" as const, push: "pushed" as const,
  checkedAt: "2026-12-09T02:00:00.000Z", ...patch });

test("source metadata removes repository credentials before it can be frozen or displayed", () => {
  expect(typeof api.normalizePluginSourceCode).toBe("function");
  const result = api.normalizePluginSourceCode([source({ repository: "https://user:secret@git.example.com/team/helpers.git?token=private#password" })]);
  expect(result[0].repository).toBe("https://git.example.com/team/helpers.git");
  expect(JSON.stringify(result)).not.toMatch(/secret|private|password/);
});

test("source URLs cannot become executable or local-file links", () => {
  expect(typeof api.sourceRepository).toBe("function");
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "ext::command", "data:text/html,secret"])
    expect(api.sourceRepository(url)).toBeNull();
  expect(api.sourceRepository("git@git.example.com:team/helper.git")).toBe("ssh://git.example.com/team/helper.git");
});

test("private provenance permits missing Git without inventing a repository or commit", () => {
  expect(typeof api.normalizePluginSourceCode).toBe("function");
  const value = api.normalizePluginSourceCode([source({ git: "not-installed", repository: null, directory: null,
    commit: null, branch: null, remote: null, worktree: "unknown", push: "unverified" })]);
  expect(value[0]).toMatchObject({ git: "not-installed", repository: null, commit: null, push: "unverified" });
});

test("root and monorepo directories stay distinct from unknown paths", () => {
  expect(typeof api.sourceDirectoryLabel).toBe("function");
  expect(api.sourceDirectoryLabel(".")).toBe("仓库根目录");
  expect(api.sourceDirectoryLabel("plugins/helper")).toBe("plugins/helper");
  expect(api.sourceDirectoryLabel(null)).toBe("未识别");
});

test("out-of-repository paths and malformed metadata cannot cross the storage boundary", () => {
  expect(typeof api.normalizePluginSourceCode).toBe("function");
  for (const directory of ["/data/home/private", "../private", "plugins/../../private", "C:\\private", ".git/config"])
    expect(() => api.normalizePluginSourceCode([source({ directory })])).toThrow();
  expect(() => api.normalizePluginSourceCode([source({ commit: "not-a-commit" })])).toThrow();
  expect(() => api.normalizePluginSourceCode(Array.from({ length: 33 }, () => source()))).toThrow();
});

test("uncommitted work and a pushed HEAD are preserved as independent observations", () => {
  expect(typeof api.normalizePluginSourceCode).toBe("function");
  expect(api.normalizePluginSourceCode([source({ worktree: "dirty", push: "pushed" })])[0])
    .toMatchObject({ worktree: "dirty", push: "pushed" });
});

test("author submission projection retains private source metadata outside its public definition", async () => {
  const { presentSubmission } = await import("../repositories/submissions");
  const row = { id: "submission", resourceId: null, artifactId: "artifact", name: "Helper", packageName: "@team/helper",
    packageVersion: "1.0.0", notes: "", definition: { format: 1 }, sourceCode: [source()], authorId: "author",
    organizationId: "org", workspaceId: "workspace", createdAt: new Date("2026-12-09T02:00:00Z"), revision: 1,
    status: "pending", reason: null, publishedVersionId: null };
  const result = presentSubmission(row as any);
  expect(result.sourceCode).toEqual([source()]);
  expect(result.definition).not.toHaveProperty("sourceCode");
});

test("source notices retain dirty-worktree warnings alongside an already pushed commit", () => {
  expect(typeof api.pluginSourceNotices).toBe("function");
  const notices = api.pluginSourceNotices(source({ worktree: "dirty", push: "pushed" }));
  expect(notices.map((row: any) => row.state)).toEqual(["dirty", "pushed"]);
  expect(api.pluginSourceNotices(source({ git: "not-installed" })).map((row: any) => row.state)).toEqual(["not-installed"]);
});
